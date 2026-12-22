import type { StockInfo } from "./api.ts";
import type { ChainKey } from "./chains.ts";
import { isLookalike } from "./lookalikes.ts";
import { stockCompany } from "./token-search.ts";

/**
 * Which share a stock token stands for, and whether the engine knows the hours it trades in. Issuers write foreign tickers with their
 * exchange's letter glued on, so Air Liquide in Paris (AI.FRx) carries "AIP", the US ticker of Arteris (AIPon): a ticker alone never
 * joins two tokens (read in the xStocks API, 2026-12-22; docs/adr/0012-asset-catalog.md).
 */

export type ShareToken = { symbol: string; stock: Pick<StockInfo, "provider" | "ticker" | "underlyingIsin" | "listing"> | null };

/**
 * An xStocks row stored before listings were read that is a foreign share by how its ticker is written: the symbol names a country
 * ("AI.FRx"), the ticker isn't letters (7203, TOYOTAx), or it is the symbol's own with the exchange's letter glued on (SAPx, SAPD). True of
 * every foreign one whose symbol ends in x on 2026-12-22, and of no US one.
 */
function unreadForeign(t: ShareToken): boolean {
  const s = t.stock;
  if (s?.provider !== "xstocks" || s.listing !== undefined || !t.symbol.endsWith("x") || t.symbol === `${s.ticker}x`) return false;
  const own = t.symbol.slice(0, -1);
  const glued = s.ticker.length === own.length + 1 && s.ticker.startsWith(own);
  return own.includes(".") || !/^[A-Za-z.]+$/.test(s.ticker) || glued;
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

/**
 * Two stock tokens known to be of different shares: other ISINs, or, where one has none, another ticker that isn't another class of the
 * same company. Weaker than !sameShare on purpose: it stops a buy of what an owner saved, so what can't be told is left alone.
 */
export function otherShare(a: ShareToken, b: ShareToken): boolean {
  if (!a.stock || !b.stock) return false;
  const [x, y] = [a.stock.underlyingIsin ?? null, b.stock.underlyingIsin ?? null];
  if (x !== null && y !== null) return x !== y;
  const [s, t] = [shareTicker(a), shareTicker(b)];
  // "BRK.B", "BRK-B" and "BRKB" are one ticker, written by different issuers.
  const plain = (ticker: string) => ticker.replace(/[^A-Z0-9]/g, "");
  if (!plain(s) || !plain(t) || plain(s) === plain(t)) return false;
  // "Alphabet (class C)" is Alphabet.
  const company = (ticker: string) => stockCompany(ticker)?.replace(/ \(class \w\)$/, "") ?? null;
  return company(s) === null || company(s) !== company(t);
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

/**
 * Why a token may not be put in a basket or suggested for one, whoever asks (panel, API, MCP); null when it may. A known look-alike is
 * refused even where it was saved before: `listingHold` is about what is added only.
 */
export function basketHold(t: ShareToken & { chain: ChainKey; address: string }): { code: "lookalike" | "foreign_listing"; reason: string } | null {
  if (isLookalike(t.chain, t.address)) return { code: "lookalike", reason: "it is a known copy with the name of a real token, not the issuer's own" };
  const listing = listingHold(t);
  return listing ? { code: "foreign_listing", reason: listing } : null;
}
