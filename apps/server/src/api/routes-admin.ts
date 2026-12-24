import { randomBytes, randomUUID } from "node:crypto";
import {
  DeviceLoginApprove,
  DeviceLoginCode,
  DeviceLoginPoll,
  DeviceLoginRequest,
  DeviceLoginResult,
  DeviceLoginStart,
  DeviceLoginStarted,
  ApiKey,
  Whoami,
  ApiKeyCreate,
  ApiKeyCreated,
  type ApiKeyScope,
  AuthAdmin,
  AuthChallenge,
  AuthChallengeRequest,
  AuthLinkChallengeRequest,
  AuthLinkRequest,
  AuthSession,
  AuthPasswordIfNeeded,
  AuthVerifyRequest,
  ChainStatus,
  CrossChainSettingsPatch,
  EventEntry,
  EventQuery,
  KeySendChange,
  KillSwitchChange,
  LIVE_CONFIRM_PHRASE,
  Overview,
  redactRpcUrl,
  RpcTestRequest,
  RpcTestResult,
  Session,
  Settings,
  SettingsPatch,
  SourcesPatch,
  TradingModeChange,
  cleanSources,
  setExplorerOverrides,
  type ChainKey,
  type Sources,
  type BridgeOp,
  type StreamEvent,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { probeRpc } from "../chains/rpc-probe.ts";
import { AdminError, AuthError, LEGACY_SESSION_COOKIE, SESSION_COOKIE, sha256, type Principal } from "./auth.ts";
import { DeviceLogins } from "./device-login.ts";
import { clearSessionCookie, eventVisibleTo, HttpError, requireAdmin, requireOwner as requireOwnerFor, setSessionCookie, type ZodApi } from "./request.ts";
import { vaultStatus } from "./vault-status.ts";
import { NOT_CONVERSION, publicExecution } from "../db/store.ts";
import { getBridgeOp, publicBridgeOp } from "../db/bridge-store.ts";
import { keyBuyLimit } from "../engine/key-buys.ts";
import { cancelKeySends, keySendLimit } from "../engine/key-sends.ts";
import { modeOf } from "./convert-preview.ts";
import pkg from "../../package.json" with { type: "json" };

const Ok = z.object({ ok: z.literal(true) });
const authLimit = { rateLimit: { max: 20, timeWindow: "1 minute" } };

/** RPC URLs often hold an API key: an API key client (an AI agent) sees only where they point. */
export function settingsView(app: App, principal?: Principal | null): Settings {
  const view = { ...app.store.getSettings(), liveAllowedByEnv: app.config.allowLive };
  if (principal?.kind !== "apikey") return view;
  const rpc = Object.fromEntries(Object.entries(view.sources.rpc).map(([chain, urls]) => [chain, urls.map(redactRpcUrl)]));
  return { ...view, sources: { ...view.sources, rpc } };
}

/** Data sources decide which servers this one talks to and which links it shows: an owner session only, never an API key. */
function requireOwner(req: FastifyRequest): void {
  if (req.principal?.kind === "apikey") throw new HttpError(403, "forbidden", "Owner session required");
  requireAdmin(req);
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "invalid url";
  }
};

/** Linking wallets needs a wallet sign-in: an API key or the no-login local mode has no wallet to compare against. */
function walletSession(req: FastifyRequest): Principal {
  const p = req.principal;
  if (!p || (p.kind !== "evm" && p.kind !== "solana") || !p.address) throw new HttpError(403, "forbidden", "Sign in with a wallet to manage sign-in wallets");
  return p;
}

/** Refused list changes and failed signatures become 4xx answers that don't look like a lost session. */
async function adminAction<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof AdminError) throw new HttpError(err.status, err.code, err.message);
    if (err instanceof AuthError) throw new HttpError(400, "link_failed", err.message);
    throw err;
  }
}

/** The move an engine event is about, or null. */
function moveOfEvent(app: App, data: unknown): BridgeOp | null {
  const id = (data as { operationId?: unknown } | null)?.operationId;
  const op = typeof id === "string" ? getBridgeOp(app.store, id) : null;
  return op ? publicBridgeOp(app.store, op) : null;
}

export function registerAdminRoutes(r: ZodApi, app: App): void {
  /** What the session alone must not do. Before there is a vault there is no password, and nothing to protect with it. */
  const withPassword = async (req: FastifyRequest, password: string | undefined, action: string): Promise<void> => {
    if (!app.vault.initialized) return;
    if (!password) throw new HttpError(400, "password_required", `Enter the master password to ${action}`);
    await app.passwords.check(
      req,
      () => app.vault.verifyPassword(password),
      (err) => {
        app.bus.log("warn", "auth.refused", `Refused to ${action}: wrong master password`, { by: req.principal?.address ?? null, ip: req.ip });
        return new HttpError(401, "wrong_password", errorMessage(err));
      },
    );
  };

  r.get("/api/health", { schema: { response: { 200: z.object({ ok: z.boolean(), version: z.string() }) } } }, async () => ({ ok: true, version: pkg.version }));

  // ---------------- auth ----------------

  r.get("/api/auth/session", { schema: { response: { 200: Session } } }, async (req) => ({
    authenticated: req.principal !== null,
    address: req.principal?.address ?? null,
    kind: req.principal ? (req.principal.kind === "apikey" ? "local" : req.principal.kind) : null,
    authMode: app.auth.mode,
    setupRequired: app.auth.setupRequired(),
  }));

  r.post("/api/auth/challenge", { config: authLimit, schema: { body: AuthChallengeRequest, response: { 200: AuthChallenge } } }, async (req) =>
    app.auth.challenge(req.body.kind, req.body.address, { host: req.headers.host ?? "localhost", ip: req.ip }),
  );

  r.post("/api/auth/verify", { config: authLimit, schema: { body: AuthVerifyRequest, response: { 200: Session } } }, async (req, reply) => {
    const { token, address } = await app.auth
      .verify(req.body, { host: req.headers.host ?? "localhost", userAgent: req.headers["user-agent"] })
      .catch((err: unknown) => {
        // The address is only what the request claimed: its signature may be the thing that failed.
        if (err instanceof AuthError)
          app.bus.log("warn", "auth.refused", `Sign-in refused: ${err.message}`, {
            address: req.body.address.slice(0, 64),
            ip: req.ip,
            groupKey: `auth.refused|${req.ip}|${err.message}`,
          });
        throw err;
      });
    // This browser's former session ends with the new one, instead of living on unseen until it expires.
    app.auth.logout(req.cookies[SESSION_COOKIE]);
    app.auth.logout(req.cookies[LEGACY_SESSION_COOKIE]);
    setSessionCookie(app, reply, token);
    app.bus.log("info", "auth", `Signed in: ${address}`);
    return { authenticated: true, address, kind: req.body.kind, authMode: app.auth.mode, setupRequired: false };
  });

  r.post("/api/auth/logout", { schema: { response: { 200: Ok } } }, async (req, reply) => {
    // Both cookies: a session from before the rename may still be in the browser under its former name.
    app.auth.logout(req.cookies[SESSION_COOKIE]);
    app.auth.logout(req.cookies[LEGACY_SESSION_COOKIE]);
    clearSessionCookie(app, reply, SESSION_COOKIE);
    clearSessionCookie(app, reply, LEGACY_SESSION_COOKIE);
    return { ok: true as const };
  });

  // ---------------- a terminal's sign-in (`diversify login`) ----------------

  const devices = new DeviceLogins();
  const unknownCode = () => new HttpError(404, "unknown_code", "That code is wrong or has expired: run diversify login again");

  r.post("/api/auth/device/start", { config: authLimit, schema: { body: DeviceLoginStart, response: { 200: DeviceLoginStarted } } }, async (req) => {
    if (app.auth.mode === "none") throw new HttpError(409, "no_sign_in", "This engine runs without sign-in: there is nothing to log in to");
    if (app.auth.setupRequired()) throw new HttpError(409, "setup_required", "This engine has no owner yet: sign in to the panel first");
    return devices.start(req.body.name, req.ip);
  });

  r.post(
    "/api/auth/device/token",
    // A terminal asks every 2 seconds.
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { body: DeviceLoginPoll, response: { 200: DeviceLoginResult } } },
    async (req) => {
      const taken = devices.take(req.body.deviceCode);
      if (taken.status !== "approved") return taken;
      const { kind, address } = taken.by;
      // Removed from the owners since they confirmed: nothing to let in.
      if ((kind !== "evm" && kind !== "solana") || !address || !app.auth.admins().some((a) => a.kind === kind && a.address === address))
        return { status: "expired" as const };
      const { token, expiresAt } = app.auth.open({ kind, address }, req.headers["user-agent"]);
      app.bus.log("warn", "auth.audit", "A terminal signed in as the owner", { by: address, name: taken.name, ip: req.ip });
      return { status: "approved" as const, token, address, expiresAt };
    },
  );

  // The code goes in the body, not the address: it stays out of access logs.
  r.post("/api/auth/device/lookup", { config: authLimit, schema: { body: DeviceLoginCode, response: { 200: DeviceLoginRequest } } }, async (req) => {
    walletSession(req);
    const found = devices.request(req.body.userCode);
    if (!found) throw unknownCode();
    return found;
  });

  r.post("/api/auth/device/approve", { config: authLimit, schema: { body: DeviceLoginApprove, response: { 200: Ok } } }, async (req) => {
    const owner = walletSession(req);
    if (!devices.request(req.body.userCode)) throw unknownCode();
    await withPassword(req, req.body.password, "let a terminal in");
    if (!devices.approve(req.body.userCode, owner)) throw unknownCode();
    return { ok: true as const };
  });

  // ---------------- sign-in wallets (owner session only) ----------------

  r.get("/api/auth/admins", { schema: { response: { 200: z.array(AuthAdmin) } } }, async (req) => app.auth.adminList(walletSession(req)));

  r.post("/api/auth/link/challenge", { config: authLimit, schema: { body: AuthLinkChallengeRequest, response: { 200: AuthChallenge } } }, async (req) => {
    const owner = walletSession(req);
    // Another owner outlives this session, so the session alone is not enough. Asked before the wallet signs anything.
    await withPassword(req, req.body.password, "add a sign-in wallet");
    return adminAction(() => app.auth.challenge(req.body.kind, req.body.address, { host: req.headers.host ?? "localhost", ip: req.ip }, owner));
  });

  r.post("/api/auth/link/verify", { config: authLimit, schema: { body: AuthLinkRequest, response: { 200: z.array(AuthAdmin) } } }, async (req) => {
    const owner = walletSession(req);
    const added = await adminAction(() => app.auth.link(owner, req.body, req.headers.host ?? "localhost"));
    app.bus.log("warn", "auth.audit", "Sign-in wallet linked", { by: owner.address, kind: added.kind, address: added.address, ip: req.ip });
    return app.auth.adminList(owner);
  });

  r.delete(
    "/api/auth/admins/:kind/:address",
    {
      config: authLimit,
      schema: {
        params: z.object({ kind: z.enum(["evm", "solana"]), address: z.string().min(20).max(64) }),
        body: AuthPasswordIfNeeded,
        response: { 200: z.array(AuthAdmin) },
      },
    },
    async (req) => {
      const owner = walletSession(req);
      await adminAction(() => app.auth.removable(owner, req.params.kind, req.params.address));
      // It ends that wallet's sessions and sign-in for good, so like adding one it takes more than a session.
      await withPassword(req, req.body?.password, "remove a sign-in wallet");
      const removed = await adminAction(() => app.auth.unlink(owner, req.params.kind, req.params.address));
      app.bus.log("warn", "auth.audit", "Sign-in wallet unlinked", { by: owner.address, kind: removed.kind, address: removed.address, ip: req.ip });
      return app.auth.adminList(owner);
    },
  );

  // ---------------- signed-in browsers (owner session only) ----------------

  r.get("/api/auth/sessions", { schema: { response: { 200: z.array(AuthSession) } } }, async (req) => app.auth.sessions(walletSession(req)));

  // A session that started after the caller's may be the owner's, back to end a stolen one: ending it takes the password, or the
  // stolen one could sign the owner out again and again until it expires.
  r.delete("/api/auth/sessions", { config: authLimit, schema: { body: AuthPasswordIfNeeded, response: { 200: z.array(AuthSession) } } }, async (req) => {
    const owner = walletSession(req);
    if (app.auth.startedAfter(owner)) await withPassword(req, req.body?.password, "end a newer session");
    const ended = app.auth.endOtherSessions(owner) + devices.withdrawApprovals();
    if (ended > 0) app.bus.log("warn", "auth.audit", `Signed out of ${ended} other session${ended === 1 ? "" : "s"}`, { by: owner.address, ip: req.ip });
    return app.auth.sessions(owner);
  });

  r.delete(
    "/api/auth/sessions/:id",
    { config: authLimit, schema: { params: z.object({ id: z.string().max(64) }), body: AuthPasswordIfNeeded, response: { 200: z.array(AuthSession) } } },
    async (req) => {
      const owner = walletSession(req);
      const { id } = req.params;
      if (app.auth.startedAfter(owner, id)) await withPassword(req, req.body?.password, "end a newer session");
      if (!app.auth.endSession(id)) throw new HttpError(404, "not_found", "That session has already ended");
      app.bus.log("warn", "auth.audit", id === owner.sessionId ? "Signed out" : "Signed out of another session", { by: owner.address, ip: req.ip });
      return app.auth.sessions(owner);
    },
  );

  // ---------------- status ----------------

  r.get("/api/chains", { schema: { response: { 200: z.array(ChainStatus) } } }, async () => app.chains.status());

  r.get("/api/overview", { schema: { response: { 200: Overview } } }, async () => {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const one = (sql: string, ...args: (string | number)[]) => Number(Object.values(app.store.db.prepare(sql).get(...args) as object)[0] ?? 0);
    const s = app.store.getSettings();
    return {
      tradingMode: s.tradingMode,
      killSwitch: s.killSwitch,
      vault: vaultStatus(app),
      chains: app.chains.status(),
      counts: {
        wallets: one("SELECT COUNT(*) FROM wallets"),
        strategies: one("SELECT COUNT(*) FROM strategies"),
        activeStrategies: one("SELECT COUNT(*) FROM strategies WHERE enabled = 1"),
        deposits24h: one("SELECT COUNT(*) FROM deposits WHERE detected_at >= ? AND (note IS NULL OR note NOT LIKE 'lane:%')", since),
        executions24h: one("SELECT COUNT(*) FROM executions WHERE created_at >= ?", since),
        failed24h: one("SELECT COUNT(*) FROM executions WHERE status = 'failed' AND created_at >= ?", since),
        held: one("SELECT COUNT(*) FROM executions WHERE status = 'held'"),
        inFlight: one("SELECT COUNT(*) FROM executions WHERE status IN ('pending','quoted','simulated','signed','submitted')"),
      },
      volume24hUsd: one(
        `SELECT COALESCE(SUM(usd_value),0) FROM executions WHERE kind IN ('auto_buy','manual_buy') AND status = 'confirmed' AND ${NOT_CONVERSION} AND created_at >= ?`,
        since,
      ),
      fees24hUsd: one("SELECT COALESCE(SUM(fee_usd),0) FROM executions WHERE created_at >= ?", since),
    };
  });

  r.get("/api/events", { schema: { querystring: EventQuery, response: { 200: z.array(EventEntry) } } }, async (req) =>
    app.store.listEvents(req.query).filter((e) => eventVisibleTo(req.principal, e)),
  );

  r.get("/api/stream", async (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    reply.raw.write(
      `data: ${JSON.stringify({ type: "state", tradingMode: app.store.getSettings().tradingMode, killSwitch: app.store.getSettings().killSwitch })}\n\n`,
    );
    // The stream outlives the check that let it in, so it is asked again before anything is sent.
    const ended = () => {
      if (app.auth.stillValid(req.principal)) return false;
      stop();
      reply.raw.end();
      return true;
    };
    const unsubscribe = app.bus.subscribe((e) => {
      if (ended()) return;
      if (e.type === "event" && !eventVisibleTo(req.principal, e.event)) return;
      reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
      // A move's steps are logged: the move itself follows, as the bridge list gives it, so a screen can show it at once.
      const op = e.type === "event" && /^(bridge|lanes)\./.test(e.event.type) ? moveOfEvent(app, e.event.data) : null;
      if (op) reply.raw.write(`data: ${JSON.stringify({ type: "move", move: op } satisfies StreamEvent)}\n\n`);
    });
    const ping = setInterval(() => {
      if (!ended()) reply.raw.write(": ping\n\n");
    }, 20_000);
    const stop = () => {
      clearInterval(ping);
      unsubscribe();
    };
    req.raw.on("close", stop);
  });

  // ---------------- settings ----------------

  r.get("/api/settings", { schema: { response: { 200: Settings } } }, async (req) => settingsView(app, req.principal));

  // What this caller may do (MCP get_permissions). Derived from the same rules the routes enforce; nothing secret in it.
  r.get("/api/whoami", { schema: { response: { 200: Whoami } } }, async (req) => {
    const p = req.principal!;
    const owner = p.kind !== "apikey";
    const scope = owner ? "admin" : p.scope;
    const settings = app.store.getSettings();
    return {
      kind: owner ? ("owner" as const) : ("apikey" as const),
      scope,
      permissions: {
        read: true,
        control: scope !== "read",
        manageStrategies: scope === "admin" || scope === "full",
        trade: scope === "admin" || scope === "full",
        transfer: owner,
        withdraw: owner,
        send: owner || scope === "full",
      },
      sendLimit: scope === "full" ? keySendLimit(app.store, modeOf(app)) : null,
      buyLimit: !owner && (scope === "admin" || scope === "full") ? keyBuyLimit(app.store, modeOf(app)) : null,
      vaultUnlocked: app.vault.unlocked,
      tradingMode: settings.tradingMode,
      killSwitch: settings.killSwitch,
    };
  });

  r.patch("/api/settings", { schema: { body: SettingsPatch, response: { 200: Settings } } }, async (req) => {
    requireAdmin(req);
    // Which venues the engine may route a buy through decides what it signs: the owner's alone, like the data sources.
    if (req.body.venues) requireOwner(req);
    app.store.updateSettings(req.body);
    if (req.body.confirmations) app.chains.reset();
    app.bus.log("info", "settings", "Settings updated", { keys: Object.keys(req.body) });
    return settingsView(app, req.principal);
  });

  r.patch("/api/settings/sources", { schema: { body: SourcesPatch, response: { 200: Settings } } }, async (req) => {
    requireOwner(req);
    const before = app.store.getSettings().sources;
    const patch = cleanSources(req.body);
    const next: Sources = {
      explorers: patch.explorers ?? before.explorers,
      checkers: patch.checkers ?? before.checkers,
      aiAssistant: patch.aiAssistant ?? before.aiAssistant,
      rpc: patch.rpc ?? before.rpc,
    };
    const changed = (Object.keys(next) as (keyof Sources)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]));
    if (changed.length === 0) return settingsView(app, req.principal);
    app.store.updateSettings({ sources: next });
    setExplorerOverrides(next.explorers);
    for (const chain of Object.keys({ ...before.rpc, ...next.rpc }) as ChainKey[]) {
      if (JSON.stringify(before.rpc[chain] ?? []) !== JSON.stringify(next.rpc[chain] ?? [])) app.chains.reset(chain);
    }
    // Hosts only: the URLs may carry API keys.
    app.bus.log("warn", "settings.audit", `Data sources changed: ${changed.join(", ")}`, {
      by: req.principal?.address ?? "local",
      ip: req.ip,
      changed,
      rpcHosts: Object.fromEntries(Object.entries(next.rpc).map(([chain, urls]) => [chain, urls.map(hostOf)])),
    });
    return settingsView(app, req.principal);
  });

  // Cross-chain: the flag that lets bridge operations run at all, and the bounds a route must stay within. Owner only, never an API key.
  r.patch("/api/settings/cross-chain", { schema: { body: CrossChainSettingsPatch, response: { 200: Settings } } }, async (req) => {
    requireOwner(req);
    const before = app.store.getSettings().crossChain;
    const next = { ...before, ...req.body };
    if (JSON.stringify(next) === JSON.stringify(before)) return settingsView(app, req.principal);
    app.store.updateSettings({ crossChain: next });
    app.bus.log(
      "warn",
      "settings.audit",
      `Cross-chain ${next.enabled ? "ON" : "off"} (max bridge fee ${next.maxBridgeFeePct}%, min gain ${next.minGainPct}%; automatic lane transfers ${next.autoLanes ? "ON" : "off"}, in transit up to $${next.maxInTransitUsd}, $${next.dailyTransferUsd} a day)`,
      {
        by: req.principal?.address ?? "local",
        ip: req.ip,
        before,
        after: next,
      },
    );
    return settingsView(app, req.principal);
  });

  // The most API keys may send, and may spend on buying, in a day (ADR 0009). Owner only: a key that could raise them would have no limit.
  const setKeyLimit = async (req: FastifyRequest, body: KeySendChange, setting: "keySends" | "keyBuys", what: string) => {
    requireOwner(req);
    const { password, ...after } = body;
    if (after.dailyUsd > app.store.getSettings()[setting].dailyUsd) await withPassword(req, password, `raise the limit for ${what} by API keys`);
    const before = app.store.getSettings()[setting];
    app.store.updateSettings({ [setting]: after });
    app.bus.log("warn", "settings.audit", `Daily limit for ${what} by API keys: $${after.dailyUsd}`, {
      by: req.principal?.address ?? "local",
      ip: req.ip,
      before,
      after,
    });
    return settingsView(app, req.principal);
  };
  r.patch("/api/settings/key-sends", { schema: { body: KeySendChange, response: { 200: Settings } } }, (req) =>
    setKeyLimit(req, req.body, "keySends", "sends"),
  );
  r.patch("/api/settings/key-buys", { schema: { body: KeySendChange, response: { 200: Settings } } }, (req) => setKeyLimit(req, req.body, "keyBuys", "buying"));

  r.post(
    "/api/settings/sources/rpc-test",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } }, schema: { body: RpcTestRequest, response: { 200: RpcTestResult } } },
    async (req) => {
      requireOwner(req);
      return probeRpc(req.body.chain, req.body.url);
    },
  );

  r.post("/api/settings/trading-mode", { config: authLimit, schema: { body: TradingModeChange, response: { 200: Settings } } }, async (req) => {
    // Live mode is the owner's switch (AGENTS.md, money rule 2). The key gate refuses every key for this path already; this holds
    // the same line if that list ever changes.
    requireOwnerFor(req, "switching the trading mode");
    if (req.body.mode === "live") {
      if (!app.config.allowLive)
        throw new HttpError(403, "live_disabled", "Live trading is disabled on this server. Set DIVERSIFY_ALLOW_LIVE=true and restart.");
      if (req.body.confirmPhrase !== LIVE_CONFIRM_PHRASE) throw new HttpError(400, "confirm_phrase", `Type exactly: ${LIVE_CONFIRM_PHRASE}`);
      if (!app.vault.unlocked) throw new HttpError(423, "vault_locked", "Unlock the vault before enabling live trading");
    }
    app.store.updateSettings({ tradingMode: req.body.mode });
    const s = app.store.getSettings();
    app.bus.log("warn", "settings.mode", `Trading mode set to ${req.body.mode.toUpperCase()} by ${req.principal?.address ?? "local"}`);
    app.bus.publish({ type: "state", tradingMode: s.tradingMode, killSwitch: s.killSwitch });
    return settingsView(app, req.principal);
  });

  r.post("/api/settings/kill-switch", { schema: { body: KillSwitchChange, response: { 200: Settings } } }, async (req) => {
    // Stopping is for anyone who may use the stop (a key of the control scope included); resuming lets money move again: the owner's.
    if (!req.body.on) requireOwnerFor(req, "turning the emergency stop off");
    // Pressed again it changes nothing, and it is not told again: a key could fill the log and the owner's chat with it.
    if (app.store.getSettings().killSwitch === req.body.on) return settingsView(app, req.principal);
    app.store.updateSettings({ killSwitch: req.body.on });
    const s = app.store.getSettings();
    const who = req.principal?.kind === "apikey" ? "API key" : (req.principal?.address ?? "local");
    app.bus.log(
      req.body.on ? "error" : "warn",
      "kill-switch",
      req.body.on ? `EMERGENCY STOP by ${who}${req.body.reason ? `: ${req.body.reason}` : ""}` : `Trading resumed by ${who}`,
    );
    app.bus.publish({ type: "state", tradingMode: s.tradingMode, killSwitch: s.killSwitch });
    return settingsView(app, req.principal);
  });

  // ---------------- API keys ----------------

  r.get("/api/api-keys", { schema: { response: { 200: z.array(ApiKey) } } }, async (req) => {
    requireAdmin(req);
    return (
      app.store.db.prepare("SELECT id, name, scope, created_at, last_used_at FROM api_keys ORDER BY created_at").all() as Record<string, string | null>[]
    ).map((k) => ({
      id: k.id!,
      name: k.name!,
      scope: k.scope as ApiKeyScope,
      createdAt: k.created_at!,
      lastUsedAt: k.last_used_at ?? null,
    }));
  });

  r.post("/api/api-keys", { schema: { body: ApiKeyCreate, response: { 200: ApiKeyCreated } } }, async (req) => {
    requireOwner(req);
    if (req.body.scope === "full") {
      // It outlives the vault's set-up: made before there is a password, it would be a key nobody confirmed.
      if (!app.vault.initialized) throw new HttpError(409, "not_initialized", "Set the master password first, then create a full key");
      await withPassword(req, req.body.password, "create a full API key");
    }
    const id = randomUUID();
    const secret = `acr_${randomBytes(24).toString("base64url")}`;
    const createdAt = new Date().toISOString();
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, req.body.name, req.body.scope, sha256(secret), createdAt);
    const [level, type] = req.body.scope === "full" ? (["warn", "settings.audit"] as const) : (["info", "api-keys"] as const);
    app.bus.log(level, type, `API key '${req.body.name}' created (${req.body.scope})`, {
      by: req.principal?.address ?? "local",
      ip: req.ip,
      keyId: id,
      scope: req.body.scope,
    });
    return { id, name: req.body.name, scope: req.body.scope, createdAt, lastUsedAt: null, secret };
  });

  r.delete("/api/api-keys/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const { cancelled } = app.store.transaction(() => {
      const key = app.store.db.prepare("SELECT name, scope FROM api_keys WHERE id = ?").get(req.params.id) as { name: string; scope: ApiKeyScope } | undefined;
      app.store.db.prepare("DELETE FROM api_keys WHERE id = ?").run(req.params.id);
      const sends = cancelKeySends(app.store, req.params.id);
      if (key) {
        const [level, type] = key.scope === "full" ? (["warn", "settings.audit"] as const) : (["info", "api-keys"] as const);
        app.bus.log(level, type, `API key '${key.name}' revoked (${key.scope})`, {
          by: req.principal?.address ?? "local",
          ip: req.ip,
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
