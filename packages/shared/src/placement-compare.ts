import type { ChainKey } from "./chains.ts";
import { liquidityProfile } from "./liquidity.ts";
import { isUsMarketOpen } from "./market-hours.ts";
import {
  type MeasureWait,
  type MinBuy,
  type PlacementCheck,
  type PlacementContext,
  type PlacementOption,
  type PlacementWhyCode,
  placementQuote,
  quotesBuy,
  type RankedPlacement,
} from "./placement.ts";
import { NO_FILL_STATUSES, type Tradability } from "./tradability.ts";
import { isPriceOnly } from "./venues.ts";

/**
 * The chain comparison of an asset: the ranking of rankPlacements with, per option, its state, the one fact that decides it and the
 * measurements behind it. It explains the ranking and never changes it. Pure: the server and the panel's simulator both use it.
 */

/** A venue that is off here is worth naming from this much more output, %: less is the noise between two quotes. */
export const BETTER_VENUE_MIN_PCT = 0.5;

export interface PlacementFacts {
  tradability: Tradability | null;
  native: boolean | null;
  stock: { provider: string; multiplier: number | null; unlistedSince?: string | undefined } | null;
  /** All pools against stablecoins and majors, USD. */
  poolsUsd: number | null;
  /** As in PlacementCandidate. */
  minBuy?: MinBuy | null;
  queued: boolean;
  position: number | null;
  wait?: MeasureWait | null;
}

type Why = NonNullable<PlacementOption["why"]>;
type Quote = ReturnType<typeof placementQuote>;

/** What can't change by waiting or by another buy size is said first. */
const ORDER: readonly PlacementCheck["code"][] = [
  "verified",
  "halted",
  "listing",
  "chain",
  "native",
  "funding",
  "minimum",
  "assessed",
  "liquidity",
  "impact",
  "network_fee",
];

const UNTOLD: Partial<Record<string, PlacementWhyCode>> = {
  MARKET_CLOSED: "market_closed",
  REFERENCE_PRICE_UNAVAILABLE: "no_share_price",
  PROVIDER_UNAVAILABLE: "venue_down",
};

function whyOf(o: RankedPlacement, f: PlacementFacts, ctx: PlacementContext, quote: Quote, limitUsd: number | null): Why | null {
  if (o.eligible === true) return null;
  const wanted = o.eligible === false ? false : null;
  const check = ORDER.map((code) => o.checks.find((c) => c.code === code && c.ok === wanted)).find((c) => c !== undefined);
  if (!check) return null;
  const why = (code: PlacementWhyCode, usd: number | null = null, pct: number | null = null): Why => ({ code, usd, pct, text: check.text });
  const failing = wanted === false;
  switch (check.code) {
    case "verified":
      return why("unverified");
    case "halted":
      return why("halted");
    case "listing":
      return why("foreign_listing");
    case "chain":
      return why("chain_off");
    case "native":
      return why("bridged");
    case "funding":
      return why("unreachable");
    case "minimum":
      return why("below_minimum", f.minBuy?.usd ?? null);
    case "network_fee": {
      const fee = ctx.networkFeeUsd[o.chain];
      return failing && fee != null ? why("network_fee", Math.ceil((fee * 10_000) / ctx.maxFeePct) / 100) : why("fee_unknown");
    }
    case "impact":
      return failing ? why("costly", null, quote?.oneWayCostPct ?? null) : why("not_measured");
    case "assessed":
    case "liquidity": {
      if (failing) {
        if (quote && NO_FILL_STATUSES.has(quote.status)) {
          if (quote.status === "HALTED") return why("halted");
          if (quote.status === "NO_SELL_ROUTE") return why("no_sale_back");
          return limitUsd === null ? why("no_market") : why("too_large", limitUsd);
        }
        return why("small_pools", f.poolsUsd ?? o.liquidityUsd);
      }
      if (!quote) return why("not_measured");
      if (Date.parse(ctx.now) - Date.parse(quote.checkedAt) > ctx.rules.maxQuoteAgeHours * 3_600_000) return why("outdated");
      const untold = UNTOLD[quote.status];
      if (untold) return why(untold);
      // A fill whose pools were never read: the quote is there, the trust floor isn't.
      const filled = quote.oneWayCostPct !== null && !NO_FILL_STATUSES.has(quote.status) && quote.sizeUsd >= ctx.buyUsd;
      return why(filled && (f.poolsUsd ?? o.liquidityUsd) === null ? "pools_unknown" : "not_measured");
    }
  }
}

/** The covering size's best quote from a venue nothing is bought at here, when it pays clearly more: one the owner can turn on first, a price only after. */
function betterVenueOf(t: Tradability | null, buyUsd: number): PlacementOption["betterVenue"] {
  const s = [...(t?.sizes ?? [])].sort((a, b) => a.usd - b.usd).find((x) => x.usd >= buyUsd);
  if (!s) return null;
  const here = Number(s.buy?.amountOut ?? 0);
  const gainOf = (a: { amountOut: string | null }) => (Number(a.amountOut) / here - 1) * 100;
  const off = s.alternatives
    .filter((a) => !a.executable && a.amountOut !== null && (here <= 0 || gainOf(a) >= BETTER_VENUE_MIN_PCT))
    .sort((a, b) => Number(isPriceOnly(a.source)) - Number(isPriceOnly(b.source)) || Number(b.amountOut) - Number(a.amountOut))[0];
  if (!off) return null;
  return { venue: off.source, gainPct: here <= 0 ? null : Math.round(gainOf(off) * 100) / 100 };
}

/**
 * The buy against the share price. Only where one token is a known number of shares: Ondo's tokens gather dividends (SPYon was worth
 * 1.35% more than one share on 2026-12-21) and its lists don't say how much, and for a bStock with a multiplier it isn't documented
 * whether the balance already counts it. A figure that can't be told from a dividend is not shown as a premium.
 */
function premiumOf(t: Tradability | null, stock: PlacementFacts["stock"], buyUsd: number): number | null {
  if (!stock || stock.provider === "ondo" || (stock.provider === "bstocks" && stock.multiplier !== 1)) return null;
  const s = [...(t?.sizes ?? [])].sort((a, b) => a.usd - b.usd).find((x) => x.usd >= buyUsd);
  return s?.status === "TRADABLE" || s?.status === "TRADABLE_WITH_LIMITS" ? (s.referenceDeviationPct ?? null) : null;
}

export function comparePlacements(
  ranked: RankedPlacement[],
  ctx: PlacementContext,
  factsOf: (o: { chain: ChainKey; address: string }) => PlacementFacts,
): PlacementOption[] {
  return ranked.map((o) => {
    const f = factsOf(o);
    const t = f.tradability;
    const quote = placementQuote(t, ctx.buyUsd, ctx.rules.maxOneWayCostPct);
    const profile = liquidityProfile(o.chain, o.address, t, {
      now: ctx.now,
      buyUsd: ctx.buyUsd,
      maxOneWayCostPct: ctx.rules.maxOneWayCostPct,
      maxAgeHours: ctx.rules.maxQuoteAgeHours,
    });
    // The largest size that fits, below this buy too: "fills up to $100" is what the owner can act on.
    const fits = profile.steps.filter((s) => s.costPct !== null && s.costPct <= ctx.rules.maxOneWayCostPct && s.usd < ctx.buyUsd).at(-1)?.usd ?? null;
    // What is read off the covering quote says something about this buy only when that quote does.
    const told = !profile.stale && quotesBuy(quote, ctx.buyUsd, ctx.rules.maxOneWayCostPct);
    const byPool = quote !== null && quote.oneWayCostPct !== null && !NO_FILL_STATUSES.has(quote.status) && quote.venue !== f.minBuy?.venue;
    const comfortable = profile.stale ? null : profile.comfortableUsd;
    return {
      ...o,
      state: o.recommended ? "best" : o.eligible === true ? "fine" : o.eligible === false ? "fails" : "unmeasured",
      why: whyOf(o, f, ctx, quote, fits),
      native: f.native,
      comfortableUsd: comfortable,
      comfortableAtMax: comfortable !== null && comfortable === profile.testedUpToUsd,
      checkedAt: profile.checkedAt,
      session: f.stock && t ? (isUsMarketOpen(new Date(t.checkedAt)) ? "open" : "closed") : null,
      premiumPct: told ? premiumOf(t, f.stock, ctx.buyUsd) : null,
      unlisted: f.stock?.unlistedSince !== undefined,
      betterVenue: told ? betterVenueOf(t, ctx.buyUsd) : null,
      minBuy: byPool ? null : (f.minBuy ?? null),
      queued: f.queued,
      position: f.position,
      wait: f.wait ?? null,
    };
  });
}
