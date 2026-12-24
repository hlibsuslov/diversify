import { randomBytes, randomUUID } from "node:crypto";
import { type ApiKeyScope, isBounded, type KeyBounds, type KeyBoundsInput, NO_KEY_BOUNDS, withBounds } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import { insertKey, type KeyRow } from "../engine/key-bounds.ts";
import { sha256 } from "./auth.ts";
import { confirmMasterPassword } from "./password-gate.ts";
import { HttpError } from "./request.ts";

/** Making an API key: the same checks and record whether the owner makes it in the panel or gives it to a terminal by its code. */

/** What a full key's right is recorded as: kept apart from the other events, and told as a warning. */
export const recordedAs = (scope: ApiKeyScope) => (scope === "full" ? (["warn", "settings.audit"] as const) : (["info", "api-keys"] as const));

/** What handing out a right of this scope takes beside the owner's session. */
export async function confirmGrant(app: App, req: FastifyRequest, scope: ApiKeyScope, password: string | undefined, action: string): Promise<void> {
  if (scope !== "full") return;
  // It outlives the vault's set-up: made before there is a password, it would be a key nobody confirmed.
  if (!app.vault.initialized) throw new HttpError(409, "not_initialized", "Set the master password first, then create a full key");
  await confirmMasterPassword(app, req, password, action);
}

/** The bounds after a change, refused when they name a strategy that doesn't exist or a time that has passed. */
export function checkedBounds(app: App, change: KeyBoundsInput, before: KeyBounds = NO_KEY_BOUNDS): KeyBounds {
  const unknown = (change.strategies ?? []).find((id) => app.store.getStrategy(id) === null);
  if (unknown !== undefined) throw new HttpError(400, "unknown_strategy", "One of these strategies doesn't exist (any more)");
  if (change.expiresAt && Date.parse(change.expiresAt) <= Date.now())
    throw new HttpError(400, "bad_expiry", "The key would expire in the past", "Pick a later time, or revoke the key.");
  return withBounds(before, change);
}

/** Makes the key and records who made it. `about` is added to the record. The secret is in the answer only: a hash is stored. */
export function issueKey(
  app: App,
  { name, scope, bounds }: { name: string; scope: ApiKeyScope; bounds: KeyBounds },
  about: { by: string; ip: string } & Record<string, string>,
): KeyRow & { secret: string } {
  const key = { id: randomUUID(), name, scope, createdAt: new Date().toISOString(), bounds };
  const secret = `acr_${randomBytes(24).toString("base64url")}`;
  app.store.transaction(() => insertKey(app.store, { ...key, hash: sha256(secret) }));
  const [level, type] = recordedAs(scope);
  app.bus.log(level, type, `API key '${name}' created (${scope})`, { ...about, keyId: key.id, scope, ...(isBounded(bounds) ? { bounds } : {}) });
  return { ...key, lastUsedAt: null, secret };
}
