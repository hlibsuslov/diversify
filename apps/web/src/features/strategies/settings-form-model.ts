import type { DraftErrors, StrategyDraft } from "./strategy-draft";

/**
 * The groups of the strategy settings form, in the order the summary rail reads them back and jumps between them. "stocks" (when to
 * buy stocks) is there only while a basket the strategy may buy holds a stock.
 */
export const FORM_SECTIONS = ["name", "source", "allocation", "timing", "stocks", "destination", "fee", "advanced"] as const;
export type FormSection = (typeof FORM_SECTIONS)[number];

/**
 * The draft fields each group edits. A field can belong to two groups (the When to buy presets set the schedule that Advanced
 * fine-tunes; the fee level and the delivery way live in the details list): a change or an error then marks both.
 */
export const SECTION_FIELDS: Record<FormSection, readonly (keyof StrategyDraft)[]> = {
  name: ["name"],
  source: ["addressMode", "newChain", "walletId", "percent", "triggerMode", "triggerNative", "triggerTokens"],
  allocation: ["allocMode", "basketId", "rotationPeriod", "rotationBasketIds", "rotationAnchor"],
  timing: ["scheduleMode", "every", "atUtc", "weekday", "thresholdUsd", "minBatchUsd"],
  stocks: ["pricingPolicy", "stockPremium", "stockLastClosePremium", "stockClosedMarket"],
  destination: ["destMode", "forwardTo", "delivery"],
  fee: ["feeLevel", "maxFeePct", "slippagePct"],
  advanced: [
    "feeLevel",
    "delivery",
    "scheduleMode",
    "every",
    "atUtc",
    "weekday",
    "thresholdUsd",
    "catchUpBps",
    "maxAssetsPerBuy",
    "executionMode",
    "maxFeePct",
    "minBatchUsd",
    "feePolicy",
    "maxLegFeePct",
    "slippagePct",
    "maxImpactPct",
    "minLiquidityUsd",
    "dex",
    "minDepositUsd",
    "dailyCapUsd",
    "minTradeUsd",
    "maxTradeUsd",
    "unavailableFunds",
  ],
};

export interface SectionMark {
  /** Differs from the saved strategy (or, for a new one, from how the form opened). */
  changed: boolean;
  /** Holds a field with an error that is being shown. */
  invalid: boolean;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Which groups were edited and which hold an error, for the marks in the section list. */
export function sectionMarks(draft: StrategyDraft, baseline: StrategyDraft, errors: DraftErrors): Record<FormSection, SectionMark> {
  const marks = {} as Record<FormSection, SectionMark>;
  for (const section of FORM_SECTIONS) {
    const fields = SECTION_FIELDS[section];
    marks[section] = {
      changed: fields.some((f) => !same(draft[f], baseline[f])),
      invalid: fields.some((f) => Boolean(errors[f])),
    };
  }
  return marks;
}

/**
 * How a wallet's deposits are split: this strategy's share, the other enabled strategies' shares, and what is left. All in percent;
 * `over` is how far the total goes past 100 (each segment is then scaled to fit the bar).
 */
export function walletShare(percent: number, otherPercent: number): { mine: number; others: number; free: number; over: number } {
  const mine = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const others = Math.max(0, otherPercent);
  const total = mine + others;
  return { mine, others, free: Math.max(0, 100 - total), over: Math.max(0, total - 100) };
}
