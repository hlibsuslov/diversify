import type { ApiKeyScope, KeyBounds } from "@diversify/shared";
import { leasesOf } from "../db/lease-store.ts";
import type { ExecutionRow, Store } from "../db/store.ts";
import { HttpError } from "../lib/http-error.ts";

/**
 * The bounds of one API key (ADR 0020), read from the database at every check and never carried along: a change by the owner, an expiry
 * or a revocation holds from the next look, also in the middle of a request.
 */

export interface KeyRow {
  id: string;
  name: string;
  scope: ApiKeyScope;
  createdAt: string;
  lastUsedAt: string | null;
  bounds: KeyBounds;
  /** Made for use from the internet (ADR 0023); set when the key is made, for good. */
  remote: boolean;
}

type Row = Record<string, string | number | null>;

/** What can't be read as a list allows no strategy, never all of them. */
function idsOf(json: string): string[] {
  try {
    const ids: unknown = JSON.parse(json);
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const keyRow = (r: Row): KeyRow => ({
  id: String(r.id),
  name: String(r.name),
  scope: r.scope as ApiKeyScope,
  createdAt: String(r.created_at),
  lastUsedAt: r.last_used_at === null ? null : String(r.last_used_at),
  bounds: {
    strategies: r.strategies === null ? null : idsOf(String(r.strategies)),
    dailyBuyUsd: r.daily_buy_usd as number | null,
    dailySendUsd: r.daily_send_usd as number | null,
    expiresAt: r.expires_at as string | null,
  },
  remote: r.remote === 1,
});

export const listKeys = (store: Store): KeyRow[] => (store.db.prepare("SELECT * FROM api_keys ORDER BY created_at").all() as Row[]).map(keyRow);

export function getKey(store: Store, id: string): KeyRow | null {
  const row = store.db.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as Row | undefined;
  return row ? keyRow(row) : null;
}

export function keyByHash(store: Store, hash: string): KeyRow | null {
  const row = store.db.prepare("SELECT * FROM api_keys WHERE key_hash = ?").get(hash) as Row | undefined;
  return row ? keyRow(row) : null;
}

export function insertKey(store: Store, key: Omit<KeyRow, "lastUsedAt"> & { hash: string }): void {
  store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at, remote) VALUES (?, ?, ?, ?, ?, ?)")
    .run(key.id, key.name, key.scope, key.hash, key.createdAt, key.remote ? 1 : 0);
  saveBounds(store, key.id, key.bounds);
}

export function saveBounds(store: Store, id: string, b: KeyBounds): void {
  store.db
    .prepare("UPDATE api_keys SET strategies = ?, daily_buy_usd = ?, daily_send_usd = ?, expires_at = ? WHERE id = ?")
    .run(b.strategies && JSON.stringify(b.strategies), b.dailyBuyUsd, b.dailySendUsd, b.expiresAt, id);
}

/** A time that can't be read is over. */
export const hasExpired = ({ expiresAt }: KeyBounds, now = Date.now()): boolean => expiresAt !== null && !(Date.parse(expiresAt) > now);

export const keyEnded = (): HttpError => new HttpError(401, "unauthorized", "This API key was revoked or has expired");

export const outOfBounds = (why: string): HttpError =>
  new HttpError(403, "out_of_bounds", why, "get_permissions shows this key's bounds. Create a strategy or basket of its own, or ask the owner to change them.");

export const NOT_ITS_STRATEGY = "This API key may only change the strategies it was given or created, and this is not one of them";

/** Call it with no await before what a key does with a strategy's pot after a wait: the key may have ended or lost the strategy since. */
export function assertKeyStrategy(store: Store, keyId: string, strategyId: string): void {
  const key = getKey(store, keyId);
  if (!key || hasExpired(key.bounds)) throw keyEnded();
  if (key.bounds.strategies?.includes(strategyId) === false) throw outOfBounds(NOT_ITS_STRATEGY);
}

/** In the transaction that creates the strategy: a key held to a list has it on the list from the start. */
export function joinKey(store: Store, keyId: string, strategyId: string): void {
  const strategies = getKey(store, keyId)?.bounds.strategies;
  if (strategies) store.db.prepare("UPDATE api_keys SET strategies = ? WHERE id = ?").run(JSON.stringify([...new Set([...strategies, strategyId])]), keyId);
}

/**
 * Whether the free money of a wallet may be spent for these strategies: they alone have it, now and ever before. What a strategy bought
 * stays on its wallet as free money, so one that another strategy has, or had, may hold what is not theirs.
 */
export function walletIsOf(store: Store, strategies: readonly string[], walletId: string): boolean {
  const leases = leasesOf(store.db, walletId);
  return leases.length > 0 && leases.every((l) => strategies.includes(l.strategyId));
}

/** Why nothing more may be signed for a send this key started: it was revoked, has expired, or the wallet is no longer in its bounds. */
export function sendRightEnded(store: Store, keyId: string, e: Pick<ExecutionRow, "walletId">): string | null {
  const key = getKey(store, keyId);
  if (key?.scope !== "full") return "Its API key was revoked";
  if (hasExpired(key.bounds)) return "Its API key has expired";
  const { strategies } = key.bounds;
  return strategies && !walletIsOf(store, strategies, e.walletId) ? "Its API key may no longer send from this wallet" : null;
}
