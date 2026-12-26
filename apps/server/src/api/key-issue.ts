import { randomBytes, randomUUID } from "node:crypto";
import {
  type ApiKeyScope,
  isBounded,
  type KeyBounds,
  type KeyBoundsInput,
  NO_KEY_BOUNDS,
  REMOTE_MAX_DAYS,
  remoteBoundsProblems,
  withBounds,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import { insertKey, type KeyRow } from "../engine/key-bounds.ts";
import { sha256 } from "./auth.ts";
import { confirmMasterPassword } from "./password-gate.ts";
import { HttpError } from "./request.ts";

/** Making an API key: the same checks and record whether the owner makes it in the panel or gives it to a terminal by its code. */

/** What a key is given: its scope, and whether it is for use from the internet. */
export interface Grant {
  scope: ApiKeyScope;
  remote: boolean;
}

/** A right that takes the master password too: to send money, or to work from anywhere (ADR 0009, 0023). */
const guarded = ({ scope, remote }: Grant) => scope === "full" || remote;

/** What a guarded key's right is recorded as: kept apart from the other events, and told as a warning. */
export const recordedAs = (grant: Grant) => (guarded(grant) ? (["warn", "settings.audit"] as const) : (["info", "api-keys"] as const));

/** What handing out this right takes beside the owner's session. */
export async function confirmGrant(app: App, req: FastifyRequest, grant: Grant, password: string | undefined, action: string): Promise<void> {
  if (!guarded(grant)) return;
  // It outlives the vault's set-up: made before there is a password, it would be a key nobody confirmed.
  if (!app.vault.initialized)
    throw new HttpError(
      409,
      "not_initialized",
      grant.remote ? "Set the master password first, then create a key for the internet" : "Set the master password first, then create a full key",
    );
  await confirmMasterPassword(app, req, password, action);
}

/** The bounds after a change, refused when they name a strategy that doesn't exist or a time that has passed. */
function checkedBounds(app: App, change: KeyBoundsInput, before: KeyBounds = NO_KEY_BOUNDS): KeyBounds {
  const unknown = (change.strategies ?? []).find((id) => app.store.getStrategy(id) === null);
  if (unknown !== undefined) throw new HttpError(400, "unknown_strategy", "One of these strategies doesn't exist (any more)");
  if (change.expiresAt && Date.parse(change.expiresAt) <= Date.now())
    throw new HttpError(400, "bad_expiry", "The key would expire in the past", "Pick a later time, or revoke the key.");
  // A deleted strategy is not shown, so an edit can't name it. The key keeps it: a wallet is the key's only while every strategy that ever
  // had it is (walletIsOf), and one edit of something else would take the wallet from it for good.
  const deleted = (before.strategies ?? []).filter((id) => app.store.getStrategy(id) === null);
  return withBounds(before, change.strategies ? { ...change, strategies: [...change.strategies, ...deleted] } : change);
}

const REMOTE_NEEDS = {
  end: `A key for the internet needs a last day at most ${REMOTE_MAX_DAYS} days away`,
  buy: "A key for the internet needs a daily limit of its own for buying",
  send: "A key for the internet needs a daily limit of its own for sends",
};

/** The same, and for a key for the internet refused when it lacks an end or a limit of its own (ADR 0023). */
export function grantBounds(app: App, grant: Grant, change: KeyBoundsInput, before?: KeyBounds): KeyBounds {
  const bounds = checkedBounds(app, change, before);
  const [problem] = grant.remote ? remoteBoundsProblems(grant.scope, bounds) : [];
  if (problem) throw new HttpError(400, "remote_needs_limits", REMOTE_NEEDS[problem]);
  return bounds;
}

/** Makes the key and records who made it. `about` is added to the record. The secret is in the answer only: a hash is stored. */
export function issueKey(
  app: App,
  { name, scope, bounds, remote }: Grant & { name: string; bounds: KeyBounds },
  about: { by: string; ip: string } & Record<string, string>,
): KeyRow & { secret: string } {
  const key = { id: randomUUID(), name, scope, createdAt: new Date().toISOString(), bounds, remote };
  const secret = `acr_${randomBytes(24).toString("base64url")}`;
  app.store.transaction(() => insertKey(app.store, { ...key, hash: sha256(secret) }));
  const [level, type] = recordedAs({ scope, remote });
  app.bus.log(level, type, remote ? `API key '${name}' created (${scope}, for the internet)` : `API key '${name}' created (${scope})`, {
    ...about,
    keyId: key.id,
    scope,
    ...(isBounded(bounds) ? { bounds } : {}),
    // Telegram tells the owner (notify/telegram.ts).
    ...(remote ? { remoteKey: name } : {}),
  });
  return { ...key, lastUsedAt: null, secret };
}
