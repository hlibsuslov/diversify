import type { WaitRecord } from "@diversify/shared";

/** The most Settings › Cross-chain takes for the bridge fee limit, %. */
const MAX_LIMIT_PCT = 5;

export interface FeeBlock {
  usd: number;
  costUsd: number;
  costPct: number;
  limitPct: number;
  /** The lowest limit, to a tenth of a percent, that lets this sum go; null when the setting doesn't reach it. */
  raiseTo: number | null;
}

/** A move the bridge fee limit holds, with the engine's own figures; null for any other wait, or with a figure missing. */
export function feeBlock(wait: WaitRecord | undefined): FeeBlock | null {
  if (!wait || (wait.code !== "size" && wait.code !== "fee")) return null;
  const { haveUsd, costUsd, costPct, limitPct } = wait;
  if (haveUsd === null || costUsd === null || costPct === null || limitPct === null || costPct <= limitPct) return null;
  const raiseTo = Math.ceil(costPct * 10 - 1e-6) / 10;
  return { usd: haveUsd, costUsd, costPct, limitPct, raiseTo: raiseTo <= MAX_LIMIT_PCT ? raiseTo : null };
}
