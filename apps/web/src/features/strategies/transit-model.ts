/** Which lane transfers need a word on a chain's row or a "needs you" (test/transit-model.test.ts). */
import type { BridgeOp, ChainKey } from "@diversify/shared";
import { canResolve, isLaneTransfer, transferPhase } from "@/features/activity/transfer-model";

/** `usualSec` is a median, which half of all transfers pass: only twice of it reads as "longer than usual". */
const DELAY_FACTOR = 2;

const toChain = (ops: readonly BridgeOp[], strategyId: string, chain: ChainKey): BridgeOp[] =>
  ops.filter((op) => isLaneTransfer(op) && op.strategyId === strategyId && op.destChain === chain);

export const delayedTo = (ops: readonly BridgeOp[], strategyId: string, chain: ChainKey, now: number): BridgeOp[] =>
  toChain(ops, strategyId, chain).filter(
    (op) => transferPhase(op) === "moving" && op.usualSec !== undefined && now - Date.parse(op.createdAt) > op.usualSec * 1000 * DELAY_FACTOR,
  );

/** The latest transfer to the chain, when it was refunded and its money is owed again (the engine's note, engine/bridge.ts creditLane). */
export function refundedTo(ops: readonly BridgeOp[], strategyId: string, chain: ChainKey): BridgeOp | null {
  const latest = toChain(ops, strategyId, chain).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  return latest?.state === "SETTLED" && latest.note?.startsWith("Refunded: owed") ? latest : null;
}

export const stuckLaneOps = (ops: readonly BridgeOp[], strategyId?: string): BridgeOp[] =>
  ops.filter((op) => isLaneTransfer(op) && canResolve(op) && (!strategyId || op.strategyId === strategyId));
