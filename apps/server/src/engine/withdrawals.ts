import type { Execution } from "@diversify/shared";
import type { Store, WalletRow } from "../db/store.ts";
import type { EventBus } from "./events.ts";

/**
 * Queues one withdrawal (a transfer out of a wallet), idempotent by key: the same key again returns the withdrawal it first
 * created, never a second one (the check and the insert are one transaction). The caller has already checked who asks and where
 * to (owner, an allowed or owner-confirmed recipient, not a blocked address).
 */
export function queueWithdrawal(
  store: Store,
  bus: EventBus,
  w: WalletRow,
  t: { asset: string; amount: string; to: string; idempotencyKey?: string; groupId?: string; note?: string; mode: Execution["mode"] },
): { id: string; repeated: boolean } {
  const created = store.transaction(() => {
    if (t.idempotencyKey) {
      const existing = store.db
        .prepare("SELECT id FROM executions WHERE kind = 'withdraw' AND wallet_id = ? AND json_extract(params, '$.idempotencyKey') = ? LIMIT 1")
        .get(w.id, t.idempotencyKey) as { id: string } | undefined;
      if (existing) return { id: existing.id, repeated: true };
    }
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
      },
    })!;
    return { id: e.id, repeated: false };
  });
  // A queued withdrawal is a normal financial event, not a warning.
  if (!created.repeated)
    bus.log("info", "withdraw", `Withdrawal queued from ${w.label} to ${t.to}`, { executionId: created.id, ...(t.groupId ? { groupId: t.groupId } : {}) });
  return created;
}
