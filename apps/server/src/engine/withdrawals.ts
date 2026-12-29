import { type Execution, NATIVE } from "@diversify/shared";
import type { CreditRow, ExecutionRow, Store, WalletRow } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";
import type { KeyBuy } from "./key-buys.ts";
import type { KeySend } from "./key-sends.ts";

/**
 * What a withdrawal writes into `credits.batch_id` of the credits it takes (money credited to strategies or owed to lanes that the
 * owner chose to send, ADR 0006): the way back when nothing was sent (settlement.ts), and what reconciliation counts as withdrawn.
 */
export const withdrawBatchId = (executionId: string): string => `withdraw:${executionId}`;
/** `credits.source_execution_id` of the change a withdrawal gives back at once: the part of the last credit it took that it doesn't send. */
export const withdrawChangeKey = (executionId: string): string => `withdraw-change:${executionId}`;
/** `credits.source_execution_id` of what a withdrawal that sent nothing gives back when its change was already spent. */
export const withdrawReturnKey = (executionId: string): string => `withdraw-return:${executionId}`;

/** What a withdrawal took from the strategies' credits, as stored on it (`params.committed`). */
export interface CommittedTake {
  /** Base units of the withdrawal's amount that were not free. */
  amount: string;
  /** The last credit, when only part of it was taken (the rest went back at once as change). */
  partial: { creditId: string; used: string } | null;
}

export function committedOf(e: { kind: string; params: Record<string, unknown> }): CommittedTake | null {
  if (e.kind !== "withdraw") return null;
  const c = e.params.committed as CommittedTake | undefined;
  return c && typeof c.amount === "string" ? c : null;
}

/**
 * SQL condition on an `executions` row `e`: a withdrawal that took strategies' credits, ended without being confirmed, and still holds
 * them because nobody knows whether its transfer went (it was given up as expired, or it landed but isn't confirmed). Until the
 * owner resolves it (a reconciliation repair: expiredVerified gives it back, sentVerified keeps it taken as sent; engine/reconcile.ts)
 * its money is neither the strategies' nor free.
 */
export const UNRESOLVED_WITHDRAWAL = `e.kind = 'withdraw' AND e.status IN ('failed', 'skipped', 'cancelled')
  AND EXISTS (SELECT 1 FROM credits t WHERE t.batch_id = 'withdraw:' || e.id)
  AND NOT EXISTS (SELECT 1 FROM credits r WHERE r.source_execution_id IN ('withdraw-return:' || e.id, 'withdraw-fee-return:' || e.id))`;

/**
 * The unresolved withdrawals of a wallet (see UNRESOLVED_WITHDRAWAL): what each one may still have sent, the part of its network fee
 * strategies' coin paid included (`params.feeTake.short`).
 */
export function unresolvedWithdrawals(store: Store, walletId: string): { id: string; asset: string; amount: bigint }[] {
  const rows = store.db
    .prepare(
      `SELECT e.id, e.asset_in, e.amount_in, json_extract(e.params, '$.feeTake.short') AS fee FROM executions e WHERE e.wallet_id = ? AND ${UNRESOLVED_WITHDRAWAL}`,
    )
    .all(walletId) as { id: string; asset_in: string; amount_in: string; fee: string | null }[];
  return rows.flatMap((r) => [
    { id: r.id, asset: r.asset_in, amount: BigInt(r.amount_in) },
    ...(r.fee ? [{ id: r.id, asset: NATIVE, amount: BigInt(r.fee) }] : []),
  ]);
}

/** Whether a withdrawal took strategies' money and it was settled since, by the chain or by the owner's repair: none of it is held any more. */
export const isTakeSettled = (store: Store, e: ExecutionRow): boolean =>
  (committedOf(e) !== null || committedFeeOf(e) !== null) &&
  store.db.prepare(`SELECT 1 FROM executions e WHERE e.id = ? AND ${UNRESOLVED_WITHDRAWAL}`).get(e.id) === undefined;

/** `credits.batch_id` of the credits of a withdrawal the owner found sent after it ended unconfirmed (a repair with sentVerified). */
export const withdrawSentBatchId = (executionId: string): string => `withdraw-sent:${executionId}`;
/** `credits.source_execution_id` of what a sent withdrawal kept for its fee beyond the fee it paid, given back to the strategies. */
export const withdrawFeeRefundKey = (executionId: string): string => `withdraw-fee-refund:${executionId}`;

/** What was kept for a withdrawal's network fee when it was queued, and the part of it strategies' coin paid (`params.feeTake`). */
export interface FeeTake {
  reserve: string;
  short: string;
}

export function feeTakeOf(e: { params: Record<string, unknown> }): FeeTake | null {
  const f = e.params.feeTake as FeeTake | undefined;
  return f && typeof f.short === "string" && typeof f.reserve === "string" ? f : null;
}

/** What was set apart for a withdrawal's network fee and rent when it was queued. */
export const feeReserveOfRow = (e: Pick<ExecutionRow, "params">): bigint => (typeof e.params.feeReserve === "string" ? BigInt(e.params.feeReserve) : 0n);

export class CommittedShortError extends Error {}

/** How long after it was asked for a withdrawal may be tried again. */
const WITHDRAW_RETRY_WINDOW_MS = 24 * 3_600_000;

/**
 * Why a failed withdrawal can't be tried again as it is; null: it can. A signed transaction may still be on chain (or land): retrying could
 * send twice. And strategies' money went back to them when it failed: sending it now would take it without asking again.
 */
export function withdrawalRetryRefusal(
  e: Pick<ExecutionRow, "kind" | "txs" | "params" | "createdAt">,
): "signed_before" | "committed_returned" | "retry_expired" | null {
  if (e.txs.length > 0) return "signed_before";
  if (committedOf(e) || committedFeeOf(e)) return "committed_returned";
  return Date.now() - Date.parse(e.createdAt) > WITHDRAW_RETRY_WINDOW_MS ? "retry_expired" : null;
}

/** The withdrawal an idempotency key already created on this wallet, if any. */
export function withdrawalByKey(store: Store, walletId: string, key: string): string | null {
  const row = store.db
    .prepare("SELECT id FROM executions WHERE kind = 'withdraw' AND wallet_id = ? AND json_extract(params, '$.idempotencyKey') = ? LIMIT 1")
    .get(walletId, key) as { id: string } | undefined;
  return row?.id ?? null;
}

/** Where the fee part of a token withdrawal's take goes: its change, what comes back, and (a reverted transfer) the fee it paid. */
export const withdrawFeeChangeKey = (executionId: string): string => `withdraw-fee-change:${executionId}`;
export const withdrawFeeReturnKey = (executionId: string): string => `withdraw-fee-return:${executionId}`;
export const withdrawFeePaidBatchId = (executionId: string): string => `withdraw-fee:${executionId}`;

/** What a token withdrawal took from strategies' coin for its network fee (`params.committedFee`). */
export function committedFeeOf(e: { kind: string; params: Record<string, unknown> }): CommittedTake | null {
  if (e.kind !== "withdraw") return null;
  const c = e.params.committedFee as CommittedTake | undefined;
  return c && typeof c.amount === "string" ? c : null;
}

/**
 * Queues one withdrawal (a transfer out of a wallet), idempotent by key: the same key again returns the withdrawal it first
 * created, never a second one (the check and the insert are one transaction). The caller has already checked who asks and where
 * to (owner, an allowed or owner-confirmed recipient, not a blocked address) and how much of it is free.
 *
 * `committed`: the part of the amount (and, for the chain's coin, of its fee) that is not free, which the owner confirmed with the
 * master password; `committedFee`: the part of a token's network fee the free coin can't pay, confirmed the same way. The same
 * transaction takes them from the wallet's open credits (real money only), oldest first; a credit taken only in part gives the rest
 * back at once as change; `audit` is written with them. If the credits no longer cover it, nothing is queued (CommittedShortError).
 */
export function queueWithdrawal(
  store: Store,
  bus: EventBus,
  w: WalletRow,
  t: {
    asset: string;
    amount: string;
    to: string;
    idempotencyKey?: string;
    groupId?: string;
    /** With `groupId`: the owner's own session asked for it, so the group may share the wallet (ADR 0035). Nobody else's withdrawals do. */
    ownersSend?: boolean;
    /** The owner confirmed `to` with the master password for this withdrawal and didn't save it: it goes there without the address book. */
    confirmedTo?: boolean;
    note?: string;
    mode: Execution["mode"];
    committed?: bigint;
    committedFee?: bigint;
    /** The fee reserve and the part of it strategies' coin pays (with committed or committedFee). */
    feeTake?: { reserve: bigint; short: bigint };
    audit?: Record<string, unknown>;
    /** The coin its network fee needs: counted as in flight until it ends (engine/residuals.ts). */
    feeReserve?: bigint;
    /** Asked for by an API key (ADR 0009). */
    keySend?: KeySend;
    /** It funds a strategy: what it counts toward the limit for buying by keys too. */
    keyBuy?: KeyBuy;
  },
): { id: string; repeated: boolean; taken: CreditRow[] } {
  const created = store.transaction(() => {
    if (t.idempotencyKey) {
      const existing = withdrawalByKey(store, w.id, t.idempotencyKey);
      if (existing) return { id: existing, repeated: true, taken: [] as CreditRow[] };
    }
    const main = pick(store, w.id, t.asset, t.committed ?? 0n);
    const fee = pick(store, w.id, NATIVE, t.committedFee ?? 0n);
    const e = store.insertExecution({
      kind: "withdraw",
      mode: t.mode,
      status: "pending",
      chain: w.chain,
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: t.asset,
      assetOut: null,
      amountIn: t.amount,
      toAddress: t.to,
      params: {
        ...(t.idempotencyKey ? { idempotencyKey: t.idempotencyKey } : {}),
        ...(t.groupId ? { groupId: t.groupId } : {}),
        ...ownersWord(w, t),
        ...(t.note ? { note: t.note } : {}),
        // The mode it was confirmed in: one confirmed on paper never goes out live, whatever the mode is when its turn comes.
        runMode: t.mode,
        ...(t.feeReserve ? { feeReserve: t.feeReserve.toString() } : {}),
        ...(t.keySend ? { apiSend: t.keySend } : {}),
        ...(t.keyBuy ? { apiBuy: t.keyBuy } : {}),
        ...(main.take ? { committed: main.take } : {}),
        ...(fee.take ? { committedFee: fee.take } : {}),
        ...(t.feeTake && t.feeTake.short > 0n && (main.take || fee.take)
          ? { feeTake: { reserve: t.feeTake.reserve.toString(), short: t.feeTake.short.toString() } }
          : {}),
      },
    })!;
    take(store, w, e.id, t.asset, main, withdrawChangeKey(e.id));
    take(store, w, e.id, NATIVE, fee, withdrawFeeChangeKey(e.id));
    const taken = [...main.credits, ...fee.credits];
    if (taken.length) {
      // The owner's decision is audited in the same write that takes the money.
      bus.log("warn", "withdraw.committed", `Withdrawal takes ${t.committed ?? 0n} of ${t.asset} credited to strategies, confirmed by the owner`, {
        ...t.audit,
        walletId: w.id,
        executionId: e.id,
        asset: t.asset,
        amount: t.amount,
        committed: (t.committed ?? 0n).toString(),
        ...(t.committedFee ? { committedFee: t.committedFee.toString() } : {}),
        strategies: [...new Set(taken.map((c) => c.strategyId))],
        credits: taken.map((c) => c.id),
      });
    }
    return { id: e.id, repeated: false, taken };
  });
  // A queued withdrawal is a normal financial event, not a warning.
  if (!created.repeated)
    bus.log("info", "withdraw", `Withdrawal queued from ${w.label} to ${t.to}`, { executionId: created.id, ...(t.groupId ? { groupId: t.groupId } : {}) });
  return created;
}

/** What the owner's own request adds to a withdrawal. */
function ownersWord(w: WalletRow, t: { to: string; groupId?: string; ownersSend?: boolean; confirmedTo?: boolean }): Record<string, unknown> {
  return {
    // Not on a contract wallet: its operator signs, on nonces that other work shares.
    ...(t.ownersSend && t.groupId && w.keySource !== "contract" ? { ownersSend: true } : {}),
    ...(t.confirmedTo ? { confirmedTo: t.to } : {}),
  };
}

interface Picked {
  credits: CreditRow[];
  take: CommittedTake | null;
  change: bigint;
}

/** The wallet's open credits of an asset that cover `need`, oldest first. */
function pick(store: Store, walletId: string, asset: string, need: bigint): Picked {
  if (need <= 0n) return { credits: [], take: null, change: 0n };
  const open = store.db
    .prepare("SELECT strategy_id FROM credits WHERE wallet_id = ? AND asset = ? AND batch_id IS NULL AND simulated = 0 GROUP BY strategy_id")
    .all(walletId, asset) as { strategy_id: string }[];
  const credits = open
    .flatMap((r) => store.openCredits(r.strategy_id))
    .filter((c) => c.walletId === walletId && c.asset === asset && !c.simulated)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const taken: CreditRow[] = [];
  let sum = 0n;
  for (const c of credits) {
    if (sum >= need) break;
    taken.push(c);
    sum += BigInt(c.amount);
  }
  if (sum < need) throw new CommittedShortError(`Only ${sum} of ${asset} is credited to strategies on this wallet, not ${need}`);
  const last = taken.at(-1)!;
  const change = sum - need;
  return {
    credits: taken,
    change,
    take: { amount: need.toString(), partial: change > 0n ? { creditId: last.id, used: (BigInt(last.amount) - change).toString() } : null },
  };
}

/** Consumes what `pick` chose under the withdrawal's batch and gives the change back at once. */
function take(store: Store, w: WalletRow, executionId: string, asset: string, p: Picked, changeKey: string): void {
  if (!p.credits.length) return;
  if (
    store.consumeCredits(
      p.credits.map((c) => c.id),
      withdrawBatchId(executionId),
    ) !== p.credits.length
  )
    throw new CommittedShortError("A credit was spent while the withdrawal was made");
  const last = p.credits.at(-1)!;
  if (p.change > 0n) {
    store.addCredit({
      strategyId: last.strategyId,
      walletId: w.id,
      depositId: null,
      sourceExecutionId: changeKey,
      asset,
      amount: p.change.toString(),
      note: "Change of a withdrawal",
      reservedFor: last.reservedFor,
      reservedForLane: last.reservedForLane ?? null,
    });
  }
}
