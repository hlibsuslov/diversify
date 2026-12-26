import { toFloat, type BridgeOp, type BridgeState } from "@diversify/shared";

/**
 * Pure rules of the transfers list: which transfers still need attention, in what order they are shown, and the money they
 * keep in flight against the owner's caps. A transfer is a bridge operation; the engine's own moves between a strategy's
 * chains have `kind: "lane"`, the owner's bridges are manual.
 */

export type TransferPhase = "stopped" | "moving" | "done" | "failed" | "retried";

const PHASE: Record<BridgeState, TransferPhase> = {
  PLANNED: "stopped",
  APPROVED: "moving",
  SOURCE_SUBMITTED: "moving",
  SOURCE_CONFIRMED: "moving",
  BRIDGE_PENDING: "moving",
  DESTINATION_RECEIVED: "moving",
  REQUOTE_REQUIRED: "stopped",
  DESTINATION_EXECUTION: "moving",
  SETTLED: "done",
  DELIVERED: "done",
  RECOVERY_REQUIRED: "stopped",
  FAILED: "failed",
};

/** stopped: waits for the owner; moving: the engine is on it; done and failed: over; retried: over with nothing lost, and sent again by itself. */
export const transferPhase = (op: BridgeOp): TransferPhase => (op.state === "FAILED" && op.retry ? "retried" : PHASE[op.state]);

export const isLaneTransfer = (op: BridgeOp): boolean => op.kind === "lane";

/**
 * What the server lets the owner settle (BridgeEngine.resolveLane): a live lane transfer that stopped for them, and a bridge of their own
 * only while it is open whether its burn landed.
 */
export const canResolve = (op: BridgeOp): boolean =>
  op.mode !== "paper" && op.state === "RECOVERY_REQUIRED" && (op.kind === "lane" || op.resumeState === "SOURCE_SUBMITTED");

/**
 * What the server lets the owner resume (BridgeEngine.resume): a transfer that asked for recovery and knows the step to return to.
 * The panel offers it for the owner's own transfers; a lane transfer is settled instead.
 */
export const canResume = (op: BridgeOp): boolean => op.kind !== "lane" && op.state === "RECOVERY_REQUIRED" && Boolean(op.resumeState);

export type ResumeStep = "send" | "check" | "deliver" | "finish";

/** What the engine does next when it returns to `state`. */
export const resumeStep = (state: BridgeState): ResumeStep =>
  state === "APPROVED" ? "send" : state === "SOURCE_SUBMITTED" ? "check" : state === "SOURCE_CONFIRMED" || state === "BRIDGE_PENDING" ? "deliver" : "finish";

const newestFirst = (a: BridgeOp, b: BridgeOp) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** Transfers that need a look come first, then those moving, each newest first; the finished ones follow, newest first. */
export function splitTransfers(ops: readonly BridgeOp[]): { open: BridgeOp[]; past: BridgeOp[] } {
  const open = ops.filter((op) => PHASE[op.state] === "stopped" || PHASE[op.state] === "moving").sort(newestFirst);
  return {
    open: [...open.filter((op) => PHASE[op.state] === "stopped"), ...open.filter((op) => PHASE[op.state] === "moving")],
    past: ops.filter((op) => PHASE[op.state] === "done" || PHASE[op.state] === "failed").sort(newestFirst),
  };
}

/** A strategy's own lane transfers for its overview: the open ones first, then the latest finished, at most `limit`. */
export function strategyTransfers(ops: readonly BridgeOp[], strategyId: string, limit: number): { shown: BridgeOp[]; total: number } {
  const mine = ops.filter((op) => op.kind === "lane" && op.strategyId === strategyId);
  const { open, past } = splitTransfers(mine);
  return { shown: [...open, ...past].slice(0, limit), total: mine.length };
}

// ---------------------------------------------------------------- the caps

/** What the server counts against `maxInTransitUsd`: live lane transfers that have not been delivered, settled or failed. */
export const countsInTransit = (op: BridgeOp): boolean =>
  op.kind === "lane" && op.mode !== "paper" && PHASE[op.state] !== "done" && PHASE[op.state] !== "failed";

const utcDayStart = (now: number): number => Math.floor(now / 86_400_000) * 86_400_000;

/**
 * What it counts against `dailyTransferUsd`: live lane transfers made since 00:00 UTC, but not one that failed before its money
 * transaction was signed (the server's `source_tx_hash IS NULL`: a signed approval alone is not that).
 */
export const countsToday = (op: BridgeOp, now: number): boolean =>
  op.kind === "lane" && op.mode !== "paper" && Date.parse(op.createdAt) >= utcDayStart(now) && !(op.state === "FAILED" && op.sourceTxHash === null);

export interface TransferUsage {
  inTransitUsd: number;
  todayUsd: number;
}

/**
 * The two figures next to the caps. A lane moves only USDT and USDC, so a transfer's dollars are its amount; the server counts the
 * value it priced at the start, which can differ by a fraction of a percent. Null while the decimals of a counted coin are unknown:
 * a total missing a transfer would show room that is not there.
 */
export function transferUsage(ops: readonly BridgeOp[], now: number, decimalsOf: (op: BridgeOp) => number | undefined): TransferUsage | null {
  let inTransitUsd = 0;
  let todayUsd = 0;
  for (const op of ops) {
    const transit = countsInTransit(op);
    const today = countsToday(op, now);
    if (!transit && !today) continue;
    const decimals = decimalsOf(op);
    if (decimals === undefined) return null;
    const usd = toFloat(op.amount, decimals);
    if (transit) inTransitUsd += usd;
    if (today) todayUsd += usd;
  }
  return { inTransitUsd, todayUsd };
}
