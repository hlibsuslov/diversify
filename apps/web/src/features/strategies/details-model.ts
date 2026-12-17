import { emptyDraft, type StrategyDraft } from "./strategy-draft";
import { detectTiming, feePatch, timingPatch } from "./speed-presets";

/** The rows of the details list, in order. */
export type DetailKey = "costs" | "delivery" | "schedule" | "batch" | "protection" | "venue" | "stocks" | "limits";

/** The draft fields each row edits: an error on one opens the row, Reset puts them back. */
export const DETAIL_FIELDS: Record<DetailKey, (keyof StrategyDraft)[]> = {
  costs: ["feeLevel", "maxFeePct", "feePolicy", "maxLegFeePct", "minBatchUsd"],
  delivery: ["delivery"],
  schedule: ["scheduleMode", "every", "atUtc", "weekday", "thresholdUsd"],
  batch: ["catchUpBps", "maxAssetsPerBuy", "executionMode"],
  protection: ["slippagePct", "maxImpactPct", "minLiquidityUsd"],
  venue: ["dex"],
  stocks: ["pricingPolicy", "stockPremium", "stockClosedMarket"],
  limits: ["minDepositUsd", "dailyCapUsd", "minTradeUsd", "maxTradeUsd", "unavailableFunds"],
};

/** The rows a draft shows: delivery only when purchases are sent on, stocks only when a basket holds one. */
export function detailKeys(draft: StrategyDraft, hasStocks: boolean): DetailKey[] {
  return (Object.keys(DETAIL_FIELDS) as DetailKey[]).filter((k) => (k !== "delivery" || draft.destMode === "forward") && (k !== "stocks" || hasStocks));
}

/**
 * What a field holds when nothing was tuned: the defaults of a new strategy, except that the When to buy choice and the fee
 * level the person picked count as the baseline for the fields they set.
 */
export function baselineOf(draft: StrategyDraft): StrategyDraft {
  const timing = detectTiming(draft);
  return { ...emptyDraft(), ...(timing === "custom" ? {} : timingPatch(timing)), ...feePatch(draft.feeLevel) };
}

const differs = (a: StrategyDraft, b: StrategyDraft, fields: (keyof StrategyDraft)[]) => fields.some((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]));

/** The detail rows that differ from the defaults (the fee level and the timing choice are choices, not tuning). */
export function customizedKeys(draft: StrategyDraft, hasStocks: boolean): DetailKey[] {
  const baseline = baselineOf(draft);
  return detailKeys(draft, hasStocks).filter((k) =>
    differs(
      draft,
      baseline,
      DETAIL_FIELDS[k].filter((f) => f !== "feeLevel"),
    ),
  );
}
