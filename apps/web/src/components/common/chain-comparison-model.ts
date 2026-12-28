/**
 * The words of an asset's chain comparison, as plain data (test/chain-comparison.test.ts). The ranking, the states and their reasons
 * come from the server (packages/shared/src/placement-compare.ts); nothing is judged here.
 */
import { type ChainKey, isPriceOnly, ownSizeUsd, type Placement, type PlacementOption, type PlacementRequest, PRICE_ONLY_VENUES } from "@diversify/shared";
import { formatFeeUsd, formatPct } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { issuerName } from "@/lib/stocks";
import { sizeText } from "./liquidity-chip-model";

export interface TokenRef {
  chain: ChainKey;
  address: string;
}

const VENUE_NAME: Record<string, string> = { "jupiter-order": "JupiterZ", kyberswap: "KyberSwap", "uniswap-api": "Uniswap API" };
/** A premium smaller than this is the noise between a quote and the last share price, %. */
export const PREMIUM_SHOWN_PCT = 0.25;
/** More failing options than this fold away: they are the answer to a second question. */
const FAILS_SHOWN = 2;

export const sameToken = (a: TokenRef, b: TokenRef | undefined): boolean =>
  b !== undefined && a.chain === b.chain && a.address.toLowerCase() === b.address.toLowerCase();

/** What to ask for the asset behind a token. The buy is asked at two digits, as it is measured, so a dragged weight rarely asks again. */
export function compareRequest(ref: TokenRef, buyUsd: number, deposit?: PlacementRequest["deposit"]): PlacementRequest {
  return { chain: ref.chain, token: ref.address, buyUsd: ownSizeUsd(Math.max(0.1, buyUsd)), ...(deposit && { deposit }) };
}

/** Who issued it, else the token itself. */
export const optionWho = (o: PlacementOption): string => issuerName(o.issuer) ?? o.symbol;

export const costText = (pct: number | null): string => (pct === null ? "—" : formatPct(pct));

/** What a buy costs in money: a percent of the buy, so small buys read in cents and nothing that costs reads as zero. */
export const costUsdText = (pct: number | null, buyUsd: number): string => (pct === null ? "—" : formatFeeUsd((pct * buyUsd) / 100));

/** "$0.19 (1.86%)". */
export const costWithPct = (pct: number, buyUsd: number): string => `${costUsdText(pct, buyUsd)} (${formatPct(pct)})`;

/**
 * The state in one phrase: the winner, how much more a fitting one costs, or the one reason an option can't be picked. Null for one
 * not measured, or whose venue is closed: its liquidity chip says so.
 */
export function stateText(o: PlacementOption, best: PlacementOption | undefined, t: Translate, buyUsd: number): string | null {
  if (o.state === "best") return t("compare.best");
  if (o.state === "fine") {
    const more = best?.costPct.total != null && o.costPct.total !== null ? o.costPct.total - best.costPct.total : 0;
    return more >= 0.005 ? t("compare.more", { cost: costUsdText(more, buyUsd) }) : t("compare.fine");
  }
  if (!o.why || o.why.code === "not_measured" || o.why.code === "outdated") return null;
  if (o.why.code === "market_closed") return o.costPct.total === null ? null : t("compare.measuredClosed");
  const { code, usd, pct } = o.why;
  // A figure the server doesn't know leaves the sentence that needs none.
  if ((code === "too_large" || code === "small_pools") && usd === null) return t("compare.why.no_market");
  return t(`compare.why.${code}`, { usd: usd === null ? "—" : sizeText(usd), pct: formatPct(pct) });
}

/** What a stock's price or a venue that is off adds, only when it can change the choice; null for most options. */
export function noteText(o: PlacementOption, t: Translate): string | null {
  const parts: string[] = o.unlisted ? [t("compare.unlisted")] : [];
  if (o.ownerPicked) parts.push(t("compare.ownerPicked"));
  if (o.premiumPct !== null && Math.abs(o.premiumPct) >= PREMIUM_SHOWN_PCT)
    parts.push(t("compare.premium", { pct: formatPct(o.premiumPct, { sign: true, digits: 1 }) }));
  if (o.betterVenue) {
    const { venue: id, gainPct } = o.betterVenue;
    const venue = VENUE_NAME[id] ?? PRICE_ONLY_VENUES[id]?.name ?? id;
    // One can be turned on; the other only says what the market would pay.
    const [only, more] = isPriceOnly(id) ? (["compare.priceOnlyOnly", "compare.priceOnly"] as const) : (["compare.venueOnly", "compare.venue"] as const);
    parts.push(gainPct === null ? t(only, { venue }) : t(more, { venue, pct: formatPct(gainPct, { digits: 1 }) }));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The lines shown at once and the failing ones folded away. The winner is first already; the token in hand never folds. */
export function splitOptions(options: readonly PlacementOption[], current?: TokenRef): { shown: PlacementOption[]; folded: PlacementOption[] } {
  const failing = options.filter((o) => o.state === "fails" && !sameToken(o, current));
  if (failing.length <= FAILS_SHOWN) return { shown: [...options], folded: [] };
  return { shown: options.filter((o) => !failing.includes(o)), folded: failing };
}

/** Why nothing is recommended, in one line. */
export function noneText(placement: Placement, t: Translate): string {
  const waiting = placement.options.filter((o) => o.eligible === null);
  const all = (code: string) => waiting.length > 0 && waiting.every((o) => o.why?.code === code && o.costPct.total !== null);
  if (all("market_closed")) return t("baskets.finder.noneClosed");
  if (all("no_share_price")) return t("baskets.finder.noneNoPrice");
  return t(waiting.length > 0 ? "baskets.finder.noneYet" : "baskets.finder.noneFits");
}

export function legendText(placement: Placement, moving: boolean, t: Translate): string {
  return [
    t(moving ? "compare.legend" : "compare.legendNoMove", { usd: sizeText(placement.buyUsd) }),
    ...(placement.session === "closed" ? [t("compare.marketClosed")] : []),
  ].join(" ");
}
