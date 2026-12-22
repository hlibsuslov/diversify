/**
 * The basket editor's liquidity, as plain data: which tokens to look at and at what size, the batch to start from, and the one
 * line of advice a row may show. The grades and the advice come from @diversify/shared (liquidity.ts); nothing here changes a weight.
 * Tested on its own (test/basket-liquidity.test.ts).
 */
import { basketLiquidityAdvice, CASH, type ChainKey, type LiquidityAdvice, type Strategy } from "@diversify/shared";
import { DEFAULT_BUY_USD } from "@/hooks/buy-context";
import type { LiquidityToken, LiquidityView } from "@/hooks/use-liquidity";
import { sizeText } from "@/components/common/liquidity-chip-model";
import type { Translate } from "@/lib/i18n";
import { rowKey, type WeightRow } from "./weight-math";

/** A batch when no strategy says what its batches are: the buy every screen starts from. */
export const DEFAULT_BATCH_USD = DEFAULT_BUY_USD;
/** The server takes addresses of at least 20 characters; the native coin ("native") and the stablecoin share are not looked at. */
const MIN_ADDRESS = 20;

const lookedAt = (row: WeightRow) => row.token !== "" && row.token !== CASH && row.token.length >= MIN_ADDRESS;

/** The strategy buys this basket, as its one basket or in its rotation. */
export const usesBasket = (s: Strategy, basketId: string): boolean =>
  (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(basketId);

/**
 * A typical batch of the strategies that buy this basket: the largest of the batches their next buys are worked out for (`batches`,
 * from the engine) and of the smallest batch each waits for (a threshold schedule or a minimum batch). $5 without any, and for a
 * basket not saved yet.
 */
export function typicalBatchUsd(strategies: readonly Strategy[], basketId: string | undefined, batches: readonly number[] = []): number {
  const smallest = strategies
    .filter((s) => basketId !== undefined && usesBasket(s, basketId))
    .flatMap((s) => [s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : null, s.minBatchUsd]);
  const amounts = [...batches, ...smallest].filter((n): n is number => n !== null && n > 0);
  return amounts.length > 0 ? Math.max(...amounts) : DEFAULT_BATCH_USD;
}

/** The batch the person typed: null when it is not a positive number (the advice then waits, the chips look at $5). */
export function parseBatch(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
}

/** Each token row at its share of the batch; one at 0% at an even share, as a token not weighed yet. */
export function rowTokens(chain: ChainKey, rows: readonly WeightRow[], batchUsd: number): LiquidityToken[] {
  return rows.filter(lookedAt).map((r) => ({ chain: r.chain ?? chain, address: r.token, buyUsd: (batchUsd * (r.bps || 10_000 / rows.length)) / 10_000 }));
}

/**
 * One piece of advice per row at most, by the row's key (its token, and its chain when it is not the basket's own). A token never
 * measured, or measured too long ago, gets none: its chip says so. One measured again keeps its advice from the last profile. No fee data reaches the panel, so the "too small for the
 * network fee" advice stays quiet until it does.
 */
export function rowAdvice(
  rows: readonly WeightRow[],
  profileOf: (token: string, chain?: ChainKey) => LiquidityView | undefined,
  batchUsd: number | null,
  minBuyUsd: (token: string) => number | null = () => null,
): Map<string, LiquidityAdvice> {
  if (batchUsd === null) return new Map();
  const profiles = new Map<string, LiquidityView>();
  for (const row of rows.filter(lookedAt)) {
    const p = profileOf(row.token, row.chain);
    if (p) profiles.set(rowKey(row), p);
  }
  const advice = basketLiquidityAdvice(
    rows.filter(lookedAt).map((r) => ({ token: rowKey(r), weightBps: r.bps })),
    profiles,
    batchUsd,
    minBuyUsd,
  );
  return new Map(advice.filter((a) => a.code !== "unmeasured").map((a) => [a.token, a]));
}

/** The advice as the row shows it. `issuers`: the row has other issuers to add, so "add another issuer" is a real way out. */
export function adviceText(a: LiquidityAdvice, t: Translate, issuers: boolean): string {
  const buy = sizeText(a.buyUsd);
  switch (a.code) {
    case "above_comfortable":
      return a.boundUsd === null
        ? t("liquidity.advice.aboveComfortableNone", { buy })
        : t("liquidity.advice.aboveComfortable", { buy, bound: sizeText(a.boundUsd) });
    case "above_limit":
      return t(issuers ? "liquidity.advice.aboveLimitIssuer" : "liquidity.advice.aboveLimit", { buy });
    case "below_fee_minimum":
      return t("liquidity.advice.belowFeeMinimum", { buy, min: sizeText(a.boundUsd ?? 0) });
    case "unmeasured":
      return "";
  }
}

/** What limits the batch: the first token not measured, over the cost limit or over comfortable, else the one that runs out first. */
export type BatchLimit =
  | { kind: "unmeasured"; count: number }
  | { kind: "over"; row: WeightRow; severity: "limit" | "comfort" | "closed" }
  /** `atMax`: every size measured is comfortable, so the batch may go further. */
  | { kind: "upTo"; row: WeightRow; batchUsd: number; atMax: boolean };

/**
 * How large a batch this basket takes comfortably, from the profiles the rows already show. A token over the limit is said first, then
 * one over comfortable, then one whose market is closed (no verdict on the batch), then what isn't known: a figure for the whole basket is only given once every token is measured.
 */
export function batchLimit(
  rows: readonly WeightRow[],
  profileOf: (token: string, chain?: ChainKey) => LiquidityView | undefined,
  batchUsd: number,
): BatchLimit | null {
  const bought = rows.filter((r) => lookedAt(r) && r.bps > 0).map((row) => ({ row, profile: profileOf(row.token, row.chain) }));
  if (bought.length === 0) return null;
  const known = bought.flatMap(({ row, profile }) => (profile && !profile.stale && profile.grade !== "unknown" ? [{ row, profile }] : []));
  const first = (over: (p: LiquidityView) => boolean) => known.find(({ profile }) => over(profile))?.row;
  const limit = first((p) => p.grade === "none");
  if (limit) return { kind: "over", row: limit, severity: "limit" };
  const comfort = first((p) => p.grade !== "closed" && p.comfortableUsd === null);
  if (comfort) return { kind: "over", row: comfort, severity: "comfort" };
  const closed = first((p) => p.grade === "closed");
  if (closed) return { kind: "over", row: closed, severity: "closed" };
  if (known.length < bought.length) return { kind: "unmeasured", count: bought.length - known.length };
  const reach = known
    .map(({ row, profile }) => ({ row, batchUsd: ((profile.comfortableUsd ?? 0) * 10_000) / row.bps, atMax: profile.comfortableUsd === profile.testedUpToUsd }))
    .sort((a, b) => a.batchUsd - b.batchUsd)[0]!;
  // The profile is read at this batch, so a comfortable one takes at least it.
  return { kind: "upTo", ...reach, batchUsd: Math.max(batchUsd, reach.batchUsd) };
}
