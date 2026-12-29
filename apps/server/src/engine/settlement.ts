import { randomUUID } from "node:crypto";
import type { ExecutionRow, Store } from "../db/store.ts";
import { oweReturned } from "./owed.ts";
import { NATIVE } from "@diversify/shared";
import {
  committedFeeOf,
  committedOf,
  withdrawBatchId,
  withdrawChangeKey,
  withdrawFeeChangeKey,
  withdrawFeePaidBatchId,
  withdrawFeeRefundKey,
  withdrawFeeReturnKey,
  withdrawReturnKey,
  withdrawSentBatchId,
  feeReserveOfRow,
  feeTakeOf,
} from "./withdrawals.ts";

/**
 * Where the pot money of a buy ends up. A batch takes money out of the pot (its credits are consumed) and hands each buy its
 * part; when the buy settles, every unit of that part is in exactly one place:
 *
 *   planned (params.potAmountIn) = spent (the swap that landed, or a paper fill)
 *                                + returned (one credit back to the pot, UNIQUE(source_execution_id))
 *                                + unbacked (params.unbackedAmount: the pot claimed more than the wallet held)
 *
 * While a transaction of the buy is signed or submitted, nothing is settled: it may still land, and returning its money then
 * would spend it twice. Call settleUnspent in the same database transaction that moves the buy to its final status, so a
 * stop between the two writes can't leave the money returned while the buy is still runnable.
 */

/** Pot money: a strategy's batch buy or gas top-up. Manual buys, withdrawals and forwards spend the wallet, not a pot. */
export function isPotFunded(e: Pick<ExecutionRow, "kind" | "strategyId" | "parentId">): boolean {
  return (e.kind === "auto_buy" || e.kind === "gas_topup") && e.strategyId !== null && e.parentId === null;
}

/** The transaction that moves the input: a buy's swap; every transaction of a withdrawal or a forward is its transfer. */
export function movesMoney(e: Pick<ExecutionRow, "kind">, t: { label: string }): boolean {
  return t.label === "swap" || e.kind === "withdraw" || e.kind === "forward";
}

export type SpendState = { kind: "spent"; amount: bigint } | { kind: "uncertain"; reason: string };

/**
 * How much of the input a buy has spent, as far as can be proven. A swap that landed spent its amount; a paper fill spent it
 * on paper. A reverted swap, an expired one, an approval or an account opened for the recipient spend none of the input.
 */
export function spendState(e: Pick<ExecutionRow, "kind" | "status" | "amountIn" | "txs">, opts: { expiredVerified?: boolean } = {}): SpendState {
  const open = e.txs.find((t) => t.state === "signed" || t.state === "submitted");
  if (open) return { kind: "uncertain", reason: `${open.label} ${open.signed.hash} is ${open.state}` };
  if (e.status === "confirmed") return { kind: "spent", amount: BigInt(e.amountIn) };
  const landed = e.txs.some((t) => movesMoney(e, t) && t.state === "confirmed");
  if (landed)
    return {
      kind: "uncertain",
      reason: `a ${e.kind === "withdraw" ? "transfer" : "swap"} landed but the ${e.kind === "withdraw" ? "withdrawal" : "buy"} is not confirmed`,
    };
  // "Expired" is the RPC's answer, not a proof: a node without the transaction history answers a landed signature with nothing.
  // Its money is returned only once the chain proved it never landed (engine/stuck.ts), or the owner checked it on an explorer (a
  // repair with expiredVerified).
  const expired = e.txs.find((t) => movesMoney(e, t) && t.state === "expired" && !t.neverLanded);
  if (expired && !opts.expiredVerified) {
    return { kind: "uncertain", reason: `swap ${expired.signed.hash} was given up as expired; verify on an explorer that it never landed` };
  }
  return { kind: "spent", amount: 0n };
}

/** The transactions that leave it uncertain (spendState): still open, landed without a confirmed trade, or given up on without proof. */
export const unknownTxs = (e: Pick<ExecutionRow, "kind" | "txs">): ExecutionRow["txs"] =>
  e.txs.filter(
    (t) => t.state === "signed" || t.state === "submitted" || (movesMoney(e, t) && (t.state === "confirmed" || (t.state === "expired" && !t.neverLanded))),
  );

/** What the pot handed this buy: recorded when it was planned, or (older rows) its amount before anything changed it. */
export function potAmount(e: Pick<ExecutionRow, "params" | "amountIn">): bigint {
  const planned = e.params.potAmountIn;
  return typeof planned === "string" && /^\d+$/.test(planned) ? BigInt(planned) : BigInt(e.amountIn);
}

export function unbackedAmount(e: Pick<ExecutionRow, "params">): bigint {
  const v = e.params.unbackedAmount;
  return typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : 0n;
}

/** The owner looked at what was given up on and said that none of it can still land (removal.ts, ADR 0029). A proof that it did wins all the same. */
export const ownerChecked = (e: Pick<ExecutionRow, "params">): boolean => e.params.ownerChecked === true;

/**
 * Pot buys that ended without anybody knowing whether their swap landed, and whose money was not returned: it is not the pot's any
 * more, and not free either (it may be back, or gone). Per wallet, or of every wallet.
 */
export const unsettledBuys = (store: Store, walletId?: string): ExecutionRow[] => unprovenBuys(store, walletId).filter((e) => !ownerChecked(e));

/** The same with those the owner answered for: what the chain itself has not settled. */
export function unprovenBuys(store: Store, walletId?: string): ExecutionRow[] {
  // +kind: found by status, the few that failed. By kind SQLite would read every buy ever made.
  const rows = store.db
    .prepare(
      `SELECT id FROM executions WHERE status IN ('failed', 'skipped', 'cancelled') AND txs != '[]' AND +kind IN ('auto_buy', 'gas_topup')
       AND parent_id IS NULL AND strategy_id IS NOT NULL ${walletId ? "AND wallet_id = ?" : ""}`,
    )
    .all(...(walletId ? [walletId] : [])) as { id: string }[];
  return rows
    .map((r) => store.getExecution(r.id)!) // read in the same synchronous call: the row can't be gone
    .filter((e) => e.params.simulated !== true && spendState(e).kind === "uncertain" && !store.hasReturnedCredit(e.id));
}

export interface Settlement {
  returned: bigint;
  /** Why nothing was returned, when nothing was. */
  held?: string;
}

/**
 * Gives back to the pot what a settled buy did not spend, once. Safe to call again: the credit is unique per execution.
 * Money of a simulated deposit goes back as simulated money. A buy whose strategy is gone has no pot to go back to.
 */
export function settleUnspent(
  store: Store,
  e: ExecutionRow,
  reason: string,
  opts: { expiredVerified?: boolean /** Back as free money, not kept for the leg's token: its plan was superseded. */; free?: boolean } = {},
): Settlement {
  if (committedOf(e) || committedFeeOf(e)) return settleWithdrawal(store, e, opts);
  if (!isPotFunded(e)) return { returned: 0n, held: "not pot money" };
  if (!store.getStrategy(e.strategyId!)) return { returned: 0n, held: "the strategy was deleted" };
  const spend = spendState(e, opts);
  if (spend.kind === "uncertain") return { returned: 0n, held: spend.reason };
  const refund = potAmount(e) - unbackedAmount(e) - spend.amount;
  if (refund <= 0n) return { returned: 0n, held: "nothing left over" };
  // Policy "keep": the money of a basket token's buy stays its own (reserved for the token) instead of going to the whole pot.
  const strategy = store.getStrategy(e.strategyId!)!;
  const legToken = typeof e.params.legToken === "string" ? e.params.legToken : e.assetOut;
  const reservedFor =
    !opts.free && strategy.unavailableFunds !== "redistribute" && e.kind === "auto_buy" && e.params.cash !== true && legToken ? legToken : null;
  const added = store.addCredit({
    strategyId: e.strategyId!,
    walletId: e.walletId,
    depositId: null,
    sourceExecutionId: e.id,
    asset: e.assetIn,
    amount: refund.toString(),
    note: `Returned: ${reason}`,
    simulated: e.params.simulated === true,
    reservedFor,
  });
  if (!added) return { returned: 0n, held: "already returned" };
  // A buy that bought nothing leaves its token owed (catch-up off, money not reserved for it); a partial one bought its token.
  if (spend.amount === 0n && reservedFor === null && !opts.free) oweReturned(store, e);
  return { returned: refund };
}

/**
 * A withdrawal that took money credited to strategies (ADR 0006) and sent nothing gives it back, once: the credits it took are open
 * again and its change is withdrawn, so the books are as they were. If the change was spent meanwhile, the part of the last credit
 * that was taken comes back as one credit instead. A sent withdrawal keeps them taken: the money left the wallet. What a token's
 * withdrawal took of strategies' coin for its fee stays taken if its transfer reached the chain (a revert pays the fee too).
 */
function settleWithdrawal(store: Store, e: ExecutionRow, opts: { expiredVerified?: boolean }): Settlement {
  const committed = committedOf(e);
  const fee = committedFeeOf(e);
  // The owner's verdict on a withdrawal named in a repair (nothing sent) covers a landed transaction too; never an open one.
  const open = e.txs.some((t) => t.state === "signed" || t.state === "submitted");
  const spend: SpendState = opts.expiredVerified && !open && e.status !== "confirmed" ? { kind: "spent", amount: 0n } : spendState(e, opts);
  if (spend.kind === "uncertain") return { returned: 0n, held: spend.reason };
  if (spend.amount > 0n) {
    refundFeeExcess(store, e);
    return { returned: 0n, held: "sent" };
  }
  const batch = withdrawBatchId(e.id);
  const taken = store.db.prepare("SELECT COUNT(*) n FROM credits WHERE batch_id = ?").get(batch) as { n: number };
  const refunded = store.db.prepare("SELECT 1 FROM credits WHERE source_execution_id IN (?, ?)").get(withdrawReturnKey(e.id), withdrawFeeReturnKey(e.id));
  if (taken.n === 0 || refunded) return { returned: 0n, held: "already returned" };
  const feePaid = fee !== null && e.txs.some((t) => t.state !== "expired");
  if (feePaid) {
    store.db.prepare("UPDATE credits SET batch_id = ? WHERE batch_id = ? AND asset = ?").run(withdrawFeePaidBatchId(e.id), batch, NATIVE);
    refundFeeExcess(store, e);
  }
  const parts = [
    committed && { take: committed, asset: e.assetIn, change: withdrawChangeKey(e.id), back: withdrawReturnKey(e.id) },
    fee && !feePaid && { take: fee, asset: NATIVE, change: withdrawFeeChangeKey(e.id), back: withdrawFeeReturnKey(e.id) },
  ].filter((p) => !!p);
  const partials = parts.map((p) => p.take.partial?.creditId ?? "");
  store.db
    .prepare(`UPDATE credits SET batch_id = NULL WHERE batch_id = ? AND id NOT IN (${partials.map(() => "?").join(", ") || "''"})`)
    .run(batch, ...partials);
  for (const { take, asset, change, back } of parts) {
    const partial = take.partial;
    if (!partial) continue;
    // Only change still meant for the same lane: netted or freed since, it is no longer that debt, and undoing it would bring the debt back.
    // Free money is free however it is written (null or released:<lane>).
    const dropped = store.db
      .prepare(
        `DELETE FROM credits WHERE source_execution_id = ? AND batch_id IS NULL
         AND CASE WHEN reserved_for_lane LIKE 'released:%' THEN NULL ELSE reserved_for_lane END
          IS (SELECT CASE WHEN reserved_for_lane LIKE 'released:%' THEN NULL ELSE reserved_for_lane END FROM credits WHERE id = ?)`,
      )
      .run(change, partial.creditId).changes;
    if (dropped > 0) {
      store.db.prepare("UPDATE credits SET batch_id = NULL WHERE id = ? AND batch_id = ?").run(partial.creditId, batch);
      continue;
    }
    const c = store.db.prepare("SELECT strategy_id, reserved_for, reserved_for_lane FROM credits WHERE id = ?").get(partial.creditId) as
      | { strategy_id: string; reserved_for: string | null; reserved_for_lane: string | null }
      | undefined;
    if (!c) continue;
    store.db
      .prepare(
        "INSERT OR IGNORE INTO credits (id, strategy_id, wallet_id, deposit_id, source_execution_id, asset, amount, note, simulated, reserved_for, reserved_for_lane, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?)",
      )
      .run(
        randomUUID(),
        c.strategy_id,
        e.walletId,
        back,
        asset,
        partial.used,
        "Returned: the withdrawal sent nothing",
        c.reserved_for,
        c.reserved_for_lane,
        new Date().toISOString(),
      );
  }
  // In the withdrawal's own asset; a token's withdrawal that took only coin for its fee returns that coin.
  const returned = committed ? BigInt(committed.amount) : feePaid ? 0n : BigInt(fee!.amount);
  // Audited in the same write as the credits it gives back.
  store.insertEvent("warn", "withdraw.returned", `Withdrawal ${e.id} sent nothing: the strategies' money it took is credited back`, {
    executionId: e.id,
    walletId: e.walletId,
    asset: e.assetIn,
    committed: committed?.amount ?? "0",
    ...(fee ? { committedFee: fee.amount, feePaid } : {}),
  });
  return feePaid && !committed ? { returned: 0n, held: "its transfer reached the chain: the fee it took was paid" } : { returned };
}

/**
 * A withdrawal the owner found sent after it ended unconfirmed (a reconciliation repair with sentVerified): its credits stay taken, under
 * `withdraw-sent:<execution>` so it is no longer held as unresolved, and what it kept for its fee beyond the fee paid goes back.
 */
export function settleSentWithdrawal(store: Store, e: ExecutionRow): bigint | string {
  if (e.txs.some((t) => t.state === "signed" || t.state === "submitted")) return "a transaction of it is still open";
  const moved = store.db.prepare("UPDATE credits SET batch_id = ? WHERE batch_id = ?").run(withdrawSentBatchId(e.id), withdrawBatchId(e.id)).changes;
  if (moved === 0) return "already settled";
  refundFeeExcess(store, e);
  store.insertEvent("warn", "withdraw.resolved", `Withdrawal ${e.id} verified by the owner as sent: the strategies' money it took stays taken`, {
    executionId: e.id,
    walletId: e.walletId,
  });
  return 0n;
}

/**
 * A withdrawal that shared its transaction may have cost more than was kept for it: the recipient's account was there when it was queued and
 * had to be opened after all. That came out of the coin kept for the others, the first of them first: this is `e`'s part, or together they
 * would give back more than was left. Read once all of them are written.
 */
function paidForOthers(store: Store, e: ExecutionRow): bigint {
  const shared = e.txs.find((t) => t.state === "confirmed")?.sweep ?? [];
  const left = shared.flatMap((id) => {
    const row = store.getExecution(id);
    return row ? [{ id, coin: feeReserveOfRow(row) - BigInt(row.feeNative ?? "0") }] : [];
  });
  let over = left.reduce((sum, r) => (r.coin < 0n ? sum - r.coin : sum), 0n);
  for (const r of left) {
    if (r.coin <= 0n) continue;
    const part = r.coin < over ? r.coin : over;
    if (r.id === e.id) return part;
    over -= part;
  }
  return 0n;
}

/**
 * What strategies' coin paid toward a withdrawal's fee was the reserve (`feeTake`), not the fee: the fee paid (`feeNative`) is known
 * once its transaction is mined, and the difference, up to what they paid, goes back to them once (to the strategy of the last coin
 * credit taken).
 */
function refundFeeExcess(store: Store, e: ExecutionRow): void {
  const take = feeTakeOf(e);
  if (!take) return;
  const excess = BigInt(take.reserve) - BigInt(e.feeNative ?? "0") - paidForOthers(store, e);
  const back = excess <= 0n ? 0n : excess < BigInt(take.short) ? excess : BigInt(take.short);
  if (back === 0n) return;
  const last = store.db
    .prepare("SELECT strategy_id, reserved_for, reserved_for_lane FROM credits WHERE batch_id IN (?, ?, ?) AND asset = ? ORDER BY created_at DESC LIMIT 1")
    .get(withdrawBatchId(e.id), withdrawFeePaidBatchId(e.id), withdrawSentBatchId(e.id), NATIVE) as
    | { strategy_id: string; reserved_for: string | null; reserved_for_lane: string | null }
    | undefined;
  if (!last) return;
  store.addCredit({
    strategyId: last.strategy_id,
    walletId: e.walletId,
    depositId: null,
    sourceExecutionId: withdrawFeeRefundKey(e.id),
    asset: NATIVE,
    amount: back.toString(),
    note: "Returned: the withdrawal's network fee cost less than was kept for it",
    reservedFor: last.reserved_for,
    reservedForLane: last.reserved_for_lane as never,
  });
}
