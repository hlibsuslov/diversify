import { randomBytes, randomUUID } from "node:crypto";
import {
  ApiKey,
  ApiKeyBoundsChange,
  ApiKeyCreate,
  ApiKeyCreated,
  type ApiKeyScope,
  isBounded,
  type KeyBounds,
  type KeyBoundsInput,
  NO_KEY_BOUNDS,
  widensBounds,
  Whoami,
  withBounds,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { publicExecution } from "../db/store.ts";
import { getKey, insertKey, type KeyRow, listKeys, saveBounds } from "../engine/key-bounds.ts";
import { keyBuyLimit, ownBuyLimit } from "../engine/key-buys.ts";
import { cancelKeySends, keySendLimit, ownSendLimit } from "../engine/key-sends.ts";
import { sha256 } from "./auth.ts";
import { modeOf } from "./convert-preview.ts";
import { confirmMasterPassword } from "./password-gate.ts";
import { configures, HttpError, requireOwner, type ZodApi } from "./request.ts";

/**
 * API keys: made, bounded (ADR 0020) and revoked by the owner alone, and what a caller may do (GET /api/whoami). A `full` key, and any
 * widening of one, takes the master password too (ADR 0009): a stolen session must not turn into a right that outlives it.
 */
export function registerApiKeyRoutes(r: ZodApi, app: App): void {
  const IdParam = z.object({ id: z.string() });
  const Ok = z.object({ ok: z.literal(true) });

  const by = (req: FastifyRequest) => ({ by: req.principal?.address ?? "local", ip: req.ip });
  /** What a full key's right is recorded as: kept apart from the other events, and told as a warning. */
  const recorded = (scope: ApiKeyScope) => (scope === "full" ? (["warn", "settings.audit"] as const) : (["info", "api-keys"] as const));

  /** Without the strategies deleted since. */
  const shown = (b: KeyBounds): KeyBounds => ({ ...b, strategies: b.strategies && b.strategies.filter((id) => app.store.getStrategy(id) !== null) });
  const view = ({ id, name, scope, createdAt, lastUsedAt, bounds }: KeyRow) => ({ id, name, scope, createdAt, lastUsedAt, bounds: shown(bounds) });

  /** What handing out a right of this scope takes beside the owner's session. */
  const confirmGrant = async (req: FastifyRequest, scope: ApiKeyScope, password: string | undefined, action: string): Promise<void> => {
    if (scope !== "full") return;
    // It outlives the vault's set-up: made before there is a password, it would be a key nobody confirmed.
    if (!app.vault.initialized) throw new HttpError(409, "not_initialized", "Set the master password first, then create a full key");
    await confirmMasterPassword(app, req, password, action);
  };

  const changed = (before: KeyBounds, change: KeyBoundsInput): KeyBounds => {
    const unknown = (change.strategies ?? []).find((id) => app.store.getStrategy(id) === null);
    if (unknown !== undefined) throw new HttpError(400, "unknown_strategy", "One of these strategies doesn't exist (any more)");
    if (change.expiresAt && Date.parse(change.expiresAt) <= Date.now())
      throw new HttpError(400, "bad_expiry", "The key would expire in the past", "Pick a later time, or revoke the key.");
    return withBounds(before, change);
  };

  // What this caller may do (MCP get_permissions). Derived from the same rules the routes enforce; nothing secret in it.
  r.get("/api/whoami", { schema: { response: { 200: Whoami } } }, async (req) => {
    const p = req.principal!;
    const key = p.kind === "apikey" ? getKey(app.store, p.keyId ?? "") : null;
    const owner = p.kind !== "apikey";
    const scope = owner ? "admin" : p.scope;
    const mode = modeOf(app);
    const spends = !owner && configures(scope);
    const settings = app.store.getSettings();
    return {
      kind: owner ? ("owner" as const) : ("apikey" as const),
      scope,
      permissions: {
        read: true,
        control: scope !== "read",
        manageStrategies: configures(scope),
        trade: configures(scope),
        transfer: owner,
        withdraw: owner,
        send: owner || scope === "full",
      },
      sendLimit: scope === "full" ? keySendLimit(app.store, mode) : null,
      buyLimit: spends ? keyBuyLimit(app.store, mode) : null,
      bounds:
        key && isBounded(key.bounds)
          ? {
              ...shown(key.bounds),
              buyLimit: spends ? ownBuyLimit(app.store, { keyId: key.id, mode }) : null,
              sendLimit: scope === "full" ? ownSendLimit(app.store, key.id, mode) : null,
            }
          : null,
      vaultUnlocked: app.vault.unlocked,
      tradingMode: settings.tradingMode,
      killSwitch: settings.killSwitch,
    };
  });

  r.get("/api/api-keys", { schema: { response: { 200: z.array(ApiKey) } } }, async (req) => {
    requireOwner(req, "reading the API keys");
    return listKeys(app.store).map(view);
  });

  r.post("/api/api-keys", { schema: { body: ApiKeyCreate, response: { 200: ApiKeyCreated } } }, async (req) => {
    requireOwner(req, "creating an API key");
    const { name, scope, password } = req.body;
    changed(NO_KEY_BOUNDS, req.body.bounds ?? {});
    await confirmGrant(req, scope, password, "create a full API key");
    const bounds = changed(NO_KEY_BOUNDS, req.body.bounds ?? {});
    const key = { id: randomUUID(), name, scope, createdAt: new Date().toISOString(), bounds };
    const secret = `acr_${randomBytes(24).toString("base64url")}`;
    app.store.transaction(() => insertKey(app.store, { ...key, hash: sha256(secret) }));
    const [level, type] = recorded(scope);
    app.bus.log(level, type, `API key '${name}' created (${scope})`, { ...by(req), keyId: key.id, scope, ...(isBounded(bounds) ? { bounds } : {}) });
    return { ...key, lastUsedAt: null, secret };
  });

  r.patch("/api/api-keys/:id", { schema: { params: IdParam, body: ApiKeyBoundsChange, response: { 200: ApiKey } } }, async (req) => {
    requireOwner(req, "changing the bounds of an API key");
    const { bounds: change, password } = req.body;
    const read = () => {
      const key = getKey(app.store, req.params.id);
      if (!key) throw new HttpError(404, "not_found", "API key not found");
      const after = changed(key.bounds, change);
      return { key, after, widens: widensBounds(key.bounds, after) };
    };
    const asked = read();
    if (asked.widens) await confirmGrant(req, asked.key.scope, password, "widen a full API key");
    return app.store.transaction(() => {
      // Read again: it may have been narrowed or revoked while the password was checked.
      const { key, after, widens } = read();
      if (widens && !asked.widens) throw new HttpError(409, "key_changed", "The key's bounds changed meanwhile", "Read them again.");
      saveBounds(app.store, key.id, after);
      const level = widens || key.scope === "full" ? "warn" : "info";
      app.bus.log(level, "settings.audit", `Bounds of API key '${key.name}' changed`, {
        ...by(req),
        keyId: key.id,
        before: key.bounds,
        after,
        widened: widens,
      });
      return view({ ...key, bounds: after });
    });
  });

  r.delete("/api/api-keys/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireOwner(req, "revoking an API key");
    const { cancelled } = app.store.transaction(() => {
      const key = getKey(app.store, req.params.id);
      app.store.db.prepare("DELETE FROM api_keys WHERE id = ?").run(req.params.id);
      const sends = cancelKeySends(app.store, req.params.id);
      if (key) {
        const [level, type] = recorded(key.scope);
        app.bus.log(level, type, `API key '${key.name}' revoked (${key.scope})`, {
          ...by(req),
          keyId: req.params.id,
          cancelled: sends.cancelled.map((e) => e.id),
          inFlight: sends.inFlight,
        });
      }
      return sends;
    });
    for (const e of cancelled) app.bus.publish({ type: "execution", execution: publicExecution(e) });
    return { ok: true as const };
  });
}
