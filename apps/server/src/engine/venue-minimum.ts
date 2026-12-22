import { ordinaryRouteFills, type MinBuy, type Token } from "@diversify/shared";
import type { ChainDriver } from "../chains/types.ts";
import type { AssetStatusRow, Store, StrategyRow } from "../db/store.ts";
import type { AssetHealth } from "./asset-health.ts";
import { lastTradability } from "./tradability.ts";

/**
 * The smallest buy of a token that only one venue fills well, where that venue takes no smaller order (Ondo on Solana: $1 at Jupiter's
 * order venue; docs/adr/0013-a-slice-waits-for-its-venues-minimum.md). A slice below it waits in the pot, kept for the token, instead of
 * being sent into a thin pool or refused again and again. This decides only whether to wait: a buy still passes every check on its own
 * fresh quote.
 */

/**
 * How far over the venue's minimum a slice is planned. The venue values the order itself: $0.999999 passed and $0.99 did not (live,
 * 2026-12-22), so 5% is what our price of the input may be off by, and what a conversion to the venue's own stablecoin loses, before
 * an order lands under it.
 */
const PLAN_MARGIN = 1.05;
/** What a conversion gave back is already the venue's stablecoin: only its price against the dollar is left to move. */
const CONVERTED_MARGIN = 1.02;
/** How long a refused buy says that the token's other routes don't fill it: as long as a measurement counts. */
const REFUSAL_MAX_AGE_MS = 24 * 3_600_000;
/** Refusals that are about the route at this size, not about the token, its price or the market's hours. */
const ROUTE_REFUSALS = new Set(["price_impact", "independent_price", "no_route"]);

/**
 * Whether a refused buy (any strategy's) says the token's ordinary routes don't fill one of `buyUsd` (0: whatever is kept for it) for
 * this strategy: a smaller buy, or one held to a looser limit, was never refused. 5% of the size is the price moving in between.
 */
function refusalCovers(status: AssetStatusRow | null | undefined, s: StrategyRow, buyUsd: number): boolean {
  if (status?.state !== "unavailable" || !ROUTE_REFUSALS.has(status.reasonCode ?? "")) return false;
  const { buyUsd: refusedUsd, limitHit } = status.detail ?? {};
  if (refusedUsd === undefined || (buyUsd > 0 && buyUsd < refusedUsd * 0.95)) return false;
  return status.reasonCode === "no_route" || (limitHit !== undefined && limitHit.limit >= s.maxPriceImpactBps / 100);
}

export interface VenueMinimum {
  /** What a slice has to be worth before it is bought, USD. */
  needUsd: number;
  min: MinBuy;
}

export interface VenueMinimumDeps {
  store: Store;
  driver: ChainDriver;
  health: Pick<AssetHealth, "get"> | null;
}

const minimumOf = (d: VenueMinimumDeps, s: StrategyRow, t: Token | null): MinBuy | null => {
  // A strategy that never forwards can't use a venue that pays only the wallet itself.
  if (!t || (s.destination.mode === "forward" && s.destination.delivery === "direct_or_defer")) return null;
  return d.driver.minBuy?.(t) ?? null;
};

/** Whether the token's other routes fill a buy of this size, as last measured or as its last buy found out; null: not known. */
function otherRoutesFill(d: VenueMinimumDeps, s: StrategyRow, token: string, min: MinBuy, buyUsd: number): boolean | null {
  const now = Date.now();
  const measured = lastTradability(d.store, s.chain, token);
  const status = d.health?.get(s.chain, token);
  const refusedAt = refusalCovers(status, s, buyUsd) ? Date.parse(status?.lastFailureAt ?? "") : NaN;
  const measuredAt = measured ? Date.parse(measured.checkedAt) : NaN;
  if (now - refusedAt <= REFUSAL_MAX_AGE_MS && !(measuredAt > refusedAt)) return false;
  // A slice between the minimum and its margin is judged like one just under the minimum: the same quote proves both.
  return ordinaryRouteFills(measured, Math.min(buyUsd, min.usd * 0.99), s.maxPriceImpactBps / 100, min.venue, new Date(now).toISOString());
}

/** Whether the owner's caps never let a buy reach `needUsd`: waiting for it would have no end. */
function capsRuleOut(d: VenueMinimumDeps, s: StrategyRow, needUsd: number): boolean {
  const settings = d.store.getSettings();
  return [s.maxTradeUsd, s.dailyCapUsd, settings.globalMaxTradeUsd, settings.globalDailyCapUsd].some((c) => c !== null && c < needUsd);
}

/**
 * The minimum a buy cut to `buyUsd` by what is left of a daily cap falls under: it waits for the next day instead of being refused, unless
 * another route is known to fill it. Not knowing is no reason to try here: the wait ends by itself.
 */
export function cutUnderMinimum(d: VenueMinimumDeps, s: StrategyRow, token: string, buyUsd: number): number | null {
  const min = minimumOf(d, s, d.store.getToken(s.chain, token));
  if (!min) return null;
  const needUsd = min.usd * PLAN_MARGIN;
  if (buyUsd >= needUsd || capsRuleOut(d, s, needUsd)) return null;
  return otherRoutesFill(d, s, token, min, buyUsd) === true ? null : needUsd;
}

/**
 * The minimum a buy of `buyUsd` has to wait for, or null when it may go ahead: it reaches the minimum, the venue is off or no use to the
 * strategy, another route fills it, nothing is known about the others (it is tried, and a refusal then tells), or the owner's caps
 * never let it reach the minimum. `converted`: money a conversion gave back for this token.
 */
export function venueMinimum(d: VenueMinimumDeps, s: StrategyRow, token: string, buyUsd: number, converted = false): VenueMinimum | null {
  const min = minimumOf(d, s, d.store.getToken(s.chain, token));
  if (!min) return null;
  const needUsd = Math.round(min.usd * (converted ? CONVERTED_MARGIN : PLAN_MARGIN) * 100) / 100;
  if (buyUsd >= needUsd) return null;
  if (capsRuleOut(d, s, needUsd)) return null;
  return otherRoutesFill(d, s, token, min, buyUsd) === false ? { needUsd, min } : null;
}
