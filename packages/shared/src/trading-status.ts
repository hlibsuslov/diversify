import { z } from "zod";
import type { Tradability } from "./tradability.ts";
import { isPriceOnly } from "./venues.ts";

/**
 * How the catalog says whether a token can be bought, from its last tradability assessment (quotes both ways, never executed).
 * `not_checked` is its own state: a token nobody assessed is not "unavailable" and not "available", and its numbers are never
 * shown as zero.
 */
export const TradingStatus = z.enum([
  "available_now",
  "available_from",
  "waiting_for_market",
  "insufficient_liquidity",
  "alternative_route",
  "restricted",
  "data_unavailable",
  "not_checked",
]);
export type TradingStatus = z.infer<typeof TradingStatus>;

/** What a list row or a comparison shows about the last assessment of a token. */
export const TradabilitySummary = z.object({
  status: TradingStatus,
  /** With available_from: the smallest quoted size that works, USD. */
  fromUsd: z.number().nullable(),
  /** The largest quoted size that works, USD; null when none did (not zero). */
  maxTradableUsd: z.number().nullable(),
  /** Some size can be bought and sold back. */
  canBuy: z.boolean(),
  /** A route to sell exactly what a buy returns was quoted for some size. */
  canSell: z.boolean(),
  checkedAt: z.string(),
  /**
   * What fills the buy at the smallest size that works: "jupiter-order" is an RFQ market maker (JupiterZ), anything else a pool route.
   * Null when no size works (or from an older server). A thin pool with a market maker that fills is not a thin market.
   */
  venue: z.string().nullable().default(null),
});
export type TradabilitySummary = z.infer<typeof TradabilitySummary>;

const WORKS = new Set(["TRADABLE", "TRADABLE_WITH_LIMITS"]);

/** The smallest figure of a list, or null for an empty one (Math.min would answer Infinity). */
const least = (xs: number[]): number | null => (xs.length ? Math.min(...xs) : null);

/** A quick check newer than the measurement reads its sizes along with it while they are at most this old (as long as a size is kept: ADR 0007). */
const SIZES_KEPT_MS = 24 * 3_600_000;

/**
 * The summary of a token's last assessment, or null for a token never assessed. A quick check newer than every measured size decides
 * whether the token can be bought: where it can, the measured sizes say the range, and where it can't, they are older and say nothing.
 */
export function tradabilitySummary(t: Tradability | null): TradabilitySummary | null {
  if (!t) return null;
  const { quick } = t;
  if (!quick) return summaryOf(t);
  const at = Date.parse(quick.checkedAt ?? t.checkedAt);
  const timeOf = (s: Tradability["sizes"][number]) => Date.parse(s.checkedAt ?? t.checkedAt);
  if (t.sizes.some((s) => timeOf(s) > at)) return summaryOf(t);
  const checkedAt = new Date(at).toISOString();
  const sizes = WORKS.has(quick.status) ? t.sizes.filter((s) => s.usd !== quick.usd && at - timeOf(s) < SIZES_KEPT_MS) : [];
  return summaryOf({ checkedAt, sizes: [quick, ...sizes] });
}

/**
 * Which size decides: any size that works makes the token available (from the smallest that works; "now" when that is the smallest size
 * quoted). Without one, the reason the smallest size failed decides, and a route only a read-only venue quotes shows as an alternative
 * route; a price-only venue's (isPriceOnly) doesn't, because no setting would make it one. Its time is the latest answer that says so: a size kept from an earlier check doesn't make a new one look old.
 */
function summaryOf(t: Pick<Tradability, "checkedAt" | "sizes">): TradabilitySummary {
  const working = t.sizes.filter((s) => WORKS.has(s.status));
  const from = least(working.map((s) => s.usd));
  const smallest = working.find((s) => s.usd === from);
  const quotedFrom = least(t.sizes.map((s) => s.usd));
  const said = (working.length ? working : t.sizes).map((s) => Date.parse(s.checkedAt ?? t.checkedAt));
  const base = {
    fromUsd: from,
    maxTradableUsd: working.length ? Math.max(...working.map((s) => s.usd)) : null,
    canBuy: working.length > 0,
    canSell: t.sizes.some((s) => s.sell !== null),
    checkedAt: said.length ? new Date(Math.max(...said)).toISOString() : t.checkedAt,
    venue: smallest?.buy?.source ?? null,
  };
  if (working.length > 0) return { ...base, status: from !== null && quotedFrom !== null && from > quotedFrom ? "available_from" : "available_now" };
  const reasons = new Set(t.sizes.map((s) => s.status));
  const has = (...codes: string[]) => codes.some((c) => reasons.has(c as never));
  const alternative = t.sizes.some((s) => s.buy === null && s.alternatives.some((a) => a.amountOut !== null && !isPriceOnly(a.source)));
  let status: TradingStatus;
  if (has("HALTED", "ACCESS_RESTRICTED")) status = "restricted";
  else if (has("MARKET_CLOSED")) status = "waiting_for_market";
  else if (alternative) status = "alternative_route";
  else if (has("INSUFFICIENT_LIQUIDITY", "EXCESSIVE_PRICE_IMPACT", "NO_BUY_ROUTE", "NO_SELL_ROUTE")) status = "insufficient_liquidity";
  else status = "data_unavailable";
  return { ...base, status };
}
