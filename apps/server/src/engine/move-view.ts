import type { ActivityMove, MoveStep } from "@diversify/shared";
import { getBridgeOp, laneBatchId, publicBridgeOp } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";

/** Read-only: a move between chains with the times of its steps (from the event log) and its links (from the credits). */

const STATE_STEP: Record<string, MoveStep["key"]> = {
  SOURCE_CONFIRMED: "sent",
  DESTINATION_RECEIVED: "arrived",
  SETTLED: "settled",
  RECOVERY_REQUIRED: "stopped",
  FAILED: "failed",
};

export function moveView(store: Store, id: string): ActivityMove | null {
  const op = getBridgeOp(store, id);
  if (!op) return null;
  const at = new Map<MoveStep["key"], string>();
  if (op.approvedAt && op.approvedBy !== "policy") at.set("approved", op.approvedAt);
  const events = store.db
    .prepare(
      "SELECT ts, type, data FROM events WHERE ts >= ? AND type IN ('bridge.signed', 'bridge.state') AND json_extract(data, '$.operationId') = ? ORDER BY id",
    )
    .all(op.createdAt, id) as { ts: string; type: string; data: string }[];
  for (const e of events) {
    const key = e.type === "bridge.signed" ? "signed" : STATE_STEP[(JSON.parse(e.data) as { state?: string }).state ?? ""];
    if (key) at.set(key, e.ts);
  }
  const list = (sql: string, arg: string) => (store.db.prepare(sql).all(arg) as { id: string }[]).map((r) => r.id);
  const credit = store.db.prepare("SELECT wallet_id FROM credits WHERE transferred_from = ?").get(id) as { wallet_id: string } | undefined;
  const over = op.state === "SETTLED" || op.state === "DELIVERED";
  return {
    op: publicBridgeOp(store, op),
    outcome: credit ? (credit.wallet_id === op.sourceWalletId ? "returned" : "arrived") : over ? (op.kind === "lane" ? "lost" : "arrived") : null,
    steps: [...at].map(([key, when]) => ({ key, at: when })).sort((a, b) => a.at.localeCompare(b.at)),
    depositIds: list("SELECT DISTINCT deposit_id id FROM credits WHERE batch_id = ? AND deposit_id IS NOT NULL", laneBatchId(id)),
    batchIds: list("SELECT DISTINCT c.batch_id id FROM credits c JOIN batches b ON b.id = c.batch_id WHERE c.transferred_from = ?", id),
  };
}

/** The moves that carried part of a deposit, oldest first. */
export function movesOfDeposit(
  store: Store,
  depositId: string,
): { id: string; sourceChain: ActivityMove["op"]["sourceChain"]; destChain: ActivityMove["op"]["destChain"] }[] {
  const rows = store.db
    .prepare(
      "SELECT DISTINCT b.id id, b.source_chain sourceChain, b.dest_chain destChain FROM credits c JOIN bridge_ops b ON c.batch_id = 'lane:' || b.id WHERE c.deposit_id = ? ORDER BY b.created_at",
    )
    .all(depositId);
  return rows as ReturnType<typeof movesOfDeposit>;
}
