import { createHash } from "node:crypto";
import { DEFAULT_KEY_SENDS, type Execution, type KeySendLimit } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";
import { getKey, hasExpired, keyEnded, sendRightEnded } from "./key-bounds.ts";
import { settleUnspent } from "./settlement.ts";

/**
 * Sends made with an API key of the `full` scope (ADR 0009). They are ordinary withdrawals and conversions; what marks them is
 * `params.apiSend`, which the daily cap adds up, a repeated request is compared with, and the emergency stop reads.
 */
export interface KeySend {
  keyId: string;
  /** What it counts toward the cap: its value and its network fee, USD. 0 for a conversion that stays on the wallet. */
  usd: number;
  /** What was asked for, so the same idempotency key with another request is refused instead of answered with the first one. */
  request: string;
}

const WINDOW_MS = 24 * 3_600_000;

export class KeySendLimitError extends Error {
  readonly code = "send_limit";
  readonly nextAction = "Send less, wait until earlier sends are more than 24 hours old, or ask the owner to raise the limit in Settings.";
}

export function keySendOf(e: { params: Record<string, unknown> }): KeySend | null {
  const s = e.params.apiSend as KeySend | undefined;
  return s && typeof s.keyId === "string" ? s : null;
}

/** Whether an API key started this: the send itself, or the transfer that follows a key's conversion. */
export function startedByKey(store: Store, e: { params: Record<string, unknown>; parentId: string | null }): boolean {
  if (keySendOf(e)) return true;
  const parent = store.buyBehind(e);
  return parent !== null && keySendOf(parent) !== null;
}

/** Why nothing more of this may be signed: the key that started it lost the right to send it (key-bounds.ts). Null: nothing against it. */
export function sendKeyEnded(store: Store, e: Pick<ExecutionRow, "params" | "parentId" | "walletId">): string | null {
  const parent = store.buyBehind(e);
  const send = keySendOf(e) ?? (parent && keySendOf(parent));
  return send && sendRightEnded(store, send.keyId, e);
}

/** The group and idempotency key a key's send is stored under: its own per key, so one never meets another key's, the panel's or a close's. */
export const keyOperationId = (keyId: string, idempotencyKey: string): string =>
  `send-${createHash("sha256").update(`${keyId}\n${idempotencyKey}`).digest("hex").slice(0, 40)}`;

/** What identifies a request, to tell a repeat of it from another one under the same idempotency key. */
export const requestPrint = (parts: unknown[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * What keys sent in the last 24 hours in this mode, all keys together, and what is left. A rolling day: a calendar one would let twice
 * the cap out around midnight. A send that still waits counts whatever its age (it may go out any minute), and a finished one for 24
 * hours after its last change, the transfer after a conversion included. One that ended without a signed transaction moved nothing
 * and does not count.
 */
export function keySendLimit(store: Store, mode: Execution["mode"]): KeySendLimit {
  const { dailyUsd } = store.getSettings().keySends ?? DEFAULT_KEY_SENDS;
  return left(dailyUsd, usedUsd(store, mode));
}

/** The same for one key and its own part of the limit (ADR 0020); null for a key without one. */
export function ownSendLimit(store: Store, keyId: string, mode: Execution["mode"]): KeySendLimit | null {
  const dailyUsd = getKey(store, keyId)?.bounds.dailySendUsd ?? null;
  return dailyUsd === null ? null : left(dailyUsd, usedUsd(store, mode, keyId));
}

/** Of the two the one that leaves this key less: what an answer to it shows. */
export function tightestSendLimit(store: Store, keyId: string, mode: Execution["mode"]): KeySendLimit {
  const [shared, own] = [keySendLimit(store, mode), ownSendLimit(store, keyId, mode)];
  return own && own.remainingUsd < shared.remainingUsd ? own : shared;
}

const left = (dailyUsd: number, usedUsd: number): KeySendLimit => ({ dailyUsd, usedUsd, remainingUsd: Math.max(0, dailyUsd - usedUsd) });

/** `keyId`: only what this key started. */
function usedUsd(store: Store, mode: Execution["mode"], keyId: string | null = null): number {
  const row = store.db
    .prepare(
      `SELECT COALESCE(SUM(json_extract(e.params, '$.apiSend.usd')), 0) AS used FROM executions e
       WHERE e.kind IN ('withdraw', 'manual_buy') AND e.mode = ? AND json_extract(e.params, '$.apiSend.usd') IS NOT NULL
         AND json_extract(e.params, '$.apiSend.keyId') = COALESCE(?, json_extract(e.params, '$.apiSend.keyId'))
         AND NOT (e.status IN ('failed', 'skipped', 'cancelled') AND json_array_length(e.txs) = 0)
         AND EXISTS (SELECT 1 FROM executions x WHERE (x.id = e.id OR (x.parent_id = e.id AND x.kind = 'forward'))
           AND (x.updated_at >= ? OR x.status NOT IN ('confirmed', 'failed', 'skipped', 'cancelled')))`,
    )
    .get(mode, keyId, new Date(Date.now() - WINDOW_MS).toISOString()) as { used: number };
  return row.used;
}

/**
 * Cancels what a revoked key queued and the engine has not signed, the transfer after a conversion included: that money stays on the
 * wallet. `inFlight` is what is being signed or was sent: the executor signs nothing more for it (sendKeyRevoked). Call it in the transaction that revokes the key.
 */
export function cancelKeySends(store: Store, keyId: string): { cancelled: ExecutionRow[]; inFlight: string[] } {
  const rows = store.db
    .prepare(
      `SELECT x.id FROM executions e JOIN executions x ON x.id = e.id OR (x.parent_id = e.id AND x.kind = 'forward')
       WHERE e.kind IN ('withdraw', 'manual_buy') AND json_extract(e.params, '$.apiSend.keyId') = ?
         AND x.status NOT IN ('confirmed', 'failed', 'skipped', 'cancelled')`,
    )
    .all(keyId) as { id: string }[];
  const cancelled: ExecutionRow[] = [];
  const inFlight: string[] = [];
  for (const { id } of rows) {
    const moved = cancelRevokedSend(store, id, ["pending", "held", "quoted"]);
    if (moved) cancelled.push(moved);
    else inFlight.push(id);
  }
  return { cancelled, inFlight };
}

/** Cancels one of them and settles its money, in a transaction; null when it is in none of the states `from`. `why`: sendKeyEnded's answer. */
export function cancelRevokedSend(store: Store, id: string, from: Execution["status"][], why = "Its API key was revoked"): ExecutionRow | null {
  return store.transaction(() => {
    const moved = store.transitionExecution(id, from, { status: "cancelled", error: why, nextAttemptAt: 0 });
    if (moved) settleUnspent(store, moved, why.replace(/^I/, "i"));
    return moved;
  });
}

/** Call it in the transaction that queues the send: two at once can't both take the last of the cap. */
export function assertKeySendLimit(store: Store, keyId: string, mode: Execution["mode"], usd: number): void {
  const key = getKey(store, keyId);
  if (!key || hasExpired(key.bounds)) throw keyEnded();
  const problem = sendProblem(store, keyId, mode, usd);
  if (problem) throw new KeySendLimitError(problem);
}

/** Why this key may not send this now, by the limit all keys share or by its own; null when both leave room. */
export function sendProblem(store: Store, keyId: string, mode: Execution["mode"], usd: number): string | null {
  const shared = keySendLimit(store, mode);
  if (!fits(shared, usd)) return limitProblem(shared, usd);
  const own = ownSendLimit(store, keyId, mode);
  if (!own || fits(own, usd)) return null;
  return `This would move $${usd.toFixed(2)} (network fee included); this key's own daily limit for sends is $${own.dailyUsd.toFixed(2)} in 24 hours and $${own.remainingUsd.toFixed(2)} of it is left`;
}

// Written so that a value that is not a number doesn't fit.
const fits = (limit: KeySendLimit, usd: number): boolean => usd >= 0 && limit.usedUsd + usd <= limit.dailyUsd;

function limitProblem(limit: KeySendLimit, usd: number): string {
  return `This would move $${usd.toFixed(2)} (network fee included); API keys may send $${limit.dailyUsd.toFixed(2)} in 24 hours and $${limit.remainingUsd.toFixed(2)} of it is left`;
}
