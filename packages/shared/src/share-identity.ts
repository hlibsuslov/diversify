import type { StockInfo } from "./api.ts";

/**
 * Which share a stock token stands for, and whether the engine knows the hours it trades in. Issuers write foreign tickers with their
 * exchange's letter glued on, so Air Liquide in Paris (AI.FRx) carries "AIP", the US ticker of Arteris (AIPon): a ticker alone never
 * joins two tokens (read in the xStocks API, 2026-12-22; docs/adr/0012-asset-catalog.md).
 */

export type ShareToken = { symbol: string; stock: Pick<StockInfo, "provider" | "ticker" | "underlyingIsin" | "listing"> | null };

/**
 * An xStocks row stored before listings were read, whose symbol isn't its ticker plus x: a foreign share under a glued ticker
 * ("AI.FRx", AIP). MSGSx (ticker MSGK) reads the same until the next sync. The old Backed tokens (bNVDA) have no x and keep plain tickers.
 */
function unreadForeign(t: ShareToken): boolean {
  const s = t.stock;
  return s?.provider === "xstocks" && s.listing === undefined && t.symbol.endsWith("x") && s.ticker !== t.symbol && t.symbol !== `${s.ticker}x`;
}

/** The share's own key: its ticker, told apart by country where it is not listed in the US ("AI.FR"). */
export function shareTicker(t: ShareToken): string {
  if (!t.stock) return "";
  return (unreadForeign(t) ? t.symbol.replace(/x$/, "") : t.stock.ticker).toUpperCase();
}

/** Two tokens of one share: the same ISIN where both are known, else the same share ticker. */
export function sameShare(a: ShareToken, b: ShareToken): boolean {
  if (!a.stock || !b.stock) return false;
  const [x, y] = [a.stock.underlyingIsin ?? null, b.stock.underlyingIsin ?? null];
  return x !== null && y !== null ? x === y : shareTicker(a) === shareTicker(b);
}

const COUNTRY = new Intl.DisplayNames(["en"], { type: "region" });

/**
 * Why a stock token is not offered because of where its share is listed; null when it may be. The engine knows only the US market's
 * hours and holidays, so a share of another exchange would be bought against the wrong session. A token already in a basket keeps
 * being bought as before: this only decides what is offered and what may be added.
 */
export function listingHold(t: ShareToken): string | null {
  if (unreadForeign(t)) return "Not a US listing, and its exchange's hours are not supported yet";
  const country = t.stock?.listing?.country;
  if (t.stock?.listing === undefined || t.stock.listing === null || country === "US") return null;
  if (!country) return "Where its share is listed isn't known, so its trading hours aren't either";
  return `Its share is listed in ${/^[A-Z]{2}$/.test(country) ? (COUNTRY.of(country) ?? country) : "another country"}: that exchange's hours are not supported yet`;
}
