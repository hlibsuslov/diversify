/** Pure rules of a move between chains as Activity and the pop-ups read it. */
import { toFloat, type ActivityMove, type BridgeOp } from "@diversify/shared";

export type MovePhase = "waits" | "moving" | "arrived" | "returned" | "needsYou" | "failed" | "retrying" | "retried";

export function movePhase(move: Pick<ActivityMove, "outcome"> & { op: Pick<BridgeOp, "state" | "retry"> }): MovePhase {
  if (move.outcome === "returned") return "returned";
  if (move.outcome === "arrived") return "arrived";
  if (move.outcome === "lost") return "failed";
  const { state } = move.op;
  if (state === "PLANNED") return "waits";
  if (state === "RECOVERY_REQUIRED" || state === "REQUOTE_REQUIRED") return "needsYou";
  // Nothing was lost and the engine sends it again by itself: no failure (BridgeOp.retry).
  if (state === "FAILED") return move.op.retry === "pending" ? "retrying" : move.op.retry === "done" ? "retried" : "failed";
  if (state === "SETTLED" || state === "DELIVERED") return "arrived";
  return "moving";
}

export interface MoveCost {
  usd: number;
  pct: number;
  /** From the quote: the money has not arrived yet. */
  estimate: boolean;
}

/** A move carries stablecoins, so its amounts are dollars: the cost is what left less what arrived. */
export function moveCost(move: Pick<ActivityMove, "outcome" | "op">, sourceDecimals: number, destDecimals: number): MoveCost | null {
  const { op, outcome } = move;
  const sent = toFloat(op.amount, sourceDecimals);
  // A refund comes back on the source chain, in the source coin.
  const got =
    op.receivedAmount !== null
      ? toFloat(op.receivedAmount, outcome === "returned" ? sourceDecimals : destDecimals)
      : op.plan.lane
        ? toFloat(op.plan.lane.quote.outAmount, destDecimals)
        : null;
  if (got === null || !(sent > 0)) return null;
  const usd = Math.max(0, sent - got);
  return { usd, pct: (usd / sent) * 100, estimate: op.receivedAmount === null };
}

/** Seconds from the go-ahead (the approval, or the start of an automatic one) to the money being there. Null until it is. */
export function moveSeconds(move: Pick<ActivityMove, "steps" | "outcome"> & { op: Pick<BridgeOp, "createdAt"> }): number | null {
  const at = (key: string) => move.steps.find((s) => s.key === key)?.at;
  const end = at("arrived") ?? (move.outcome ? at("settled") : undefined);
  if (!end) return null;
  return Math.max(0, Math.round((Date.parse(end) - Date.parse(at("approved") ?? move.op.createdAt)) / 1000));
}
