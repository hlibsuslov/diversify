import type { Execution } from "@diversify/shared";
import type { CreditRow, Store, WalletRow } from "../db/store.ts";
import type { EventBus } from "./events.ts";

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

export class CommittedShortError extends Error {}

/** The withdrawal an idempotency key already created on this wallet, if any. */
export function withdrawalByKey(store: Store, walletId: string, key: string): string | null {
  const row = store.db
    .prepare("SELECT id FROM executions WHERE kind = 'withdraw' AND wallet_id = ? AND json_extract(params, '$.idempotencyKey') = ? LIMIT 1")
    .get(walletId, key) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * Queues one withdrawal (a transfer out of a wallet), idempotent by key: the same key again returns the withdrawal it first
 * created, never a second one (the check and the insert are one transaction). The caller has already checked who asks and where
 * to (owner, an allowed or owner-confirmed recipient, not a blocked address) and how much of it is free.
 *
 * `committed`: the part of the amount that is not free, which the owner confirmed with the master password. The same transaction
 * takes it from the wallet's open credits of this asset (real money only), oldest first; a credit taken only in part gives the rest
 * back at once as change. If the credits no longer cover it, nothing is queued (CommittedShortError).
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
    note?: string;
    mode: Execution["mode"];
    committed?: bigint;
  },
): { id: string; repeated: boolean; taken: CreditRow[] } {
  const created = store.transaction(() => {
    if (t.idempotencyKey) {
      const existing = withdrawalByKey(store, w.id, t.idempotencyKey);
      if (existing) return { id: existing, repeated: true, taken: [] as CreditRow[] };
    }
    const need = t.committed ?? 0n;
    const taken: CreditRow[] = [];
    let sum = 0n;
    if (need > 0n) {
      const open = store.db
        .prepare("SELECT strategy_id FROM credits WHERE wallet_id = ? AND asset = ? AND batch_id IS NULL AND simulated = 0 GROUP BY strategy_id")
        .all(w.id, t.asset) as { strategy_id: string }[];
      const credits = open
        .flatMap((r) => store.openCredits(r.strategy_id))
        .filter((c) => c.walletId === w.id && c.asset === t.asset && !c.simulated)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const c of credits) {
        if (sum >= need) break;
        taken.push(c);
        sum += BigInt(c.amount);
      }
      if (sum < need) throw new CommittedShortError(`Only ${sum} of ${t.asset} is credited to strategies on this wallet, not ${need}`);
    }
    const last = taken.at(-1);
    const change = sum - need;
    const committed: CommittedTake | null =
      need > 0n
        ? { amount: need.toString(), partial: change > 0n && last ? { creditId: last.id, used: (BigInt(last.amount) - change).toString() } : null }
        : null;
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
        ...(t.note ? { note: t.note } : {}),
        ...(committed ? { committed } : {}),
      },
    })!;
    if (taken.length) {
      if (
        store.consumeCredits(
          taken.map((c) => c.id),
          withdrawBatchId(e.id),
        ) !== taken.length
      )
        throw new CommittedShortError("A credit was spent while the withdrawal was made");
      if (change > 0n && last) {
        store.addCredit({
          strategyId: last.strategyId,
          walletId: w.id,
          depositId: null,
          sourceExecutionId: withdrawChangeKey(e.id),
          asset: t.asset,
          amount: change.toString(),
          note: "Change of a withdrawal",
          reservedFor: last.reservedFor,
          reservedForLane: last.reservedForLane ?? null,
        });
      }
    }
    return { id: e.id, repeated: false, taken };
  });
  // A queued withdrawal is a normal financial event, not a warning.
  if (!created.repeated)
    bus.log("info", "withdraw", `Withdrawal queued from ${w.label} to ${t.to}`, { executionId: created.id, ...(t.groupId ? { groupId: t.groupId } : {}) });
  return created;
}
