import type { MarketSource, Token } from "./api.ts";
import { CHAINS } from "./chains.ts";
import { assetKindOf } from "./placement.ts";

/** A figure older than this is shown with its age. CoinGecko is swept every 30 min, tokens in use every 5 to 15 min, the rest of the catalog every 6 h. */
export const MARKET_STALE_MS = 60 * 60_000;

/**
 * Why a figure has or lacks a value: `value`; `pending` (no source asked yet); `none` (asked, no source has it); `etf` (a fund has
 * no market cap); `cap_off`, `cap_unreported` (a company's market cap: SEC EDGAR is not set up, or has no share count for it);
 * `testnet` (test networks have no market).
 */
export type FigureState = "value" | "pending" | "none" | "etf" | "cap_off" | "cap_unreported" | "testnet";

export interface MarketFigure {
  value: number | null;
  state: FigureState;
  source: MarketSource | null;
  /** `asset`: the asset's own figure on every chain and issuer; `token`: this token on its chain. */
  scope: "asset" | "token" | null;
  /** Volume only: `dex`: the token's DEX pairs on its chain; `all`: every venue trading the asset. */
  venue?: "dex" | "all";
  asOf: string | null;
}

export interface MarketFigures {
  price: MarketFigure;
  change: MarketFigure;
  volume: MarketFigure;
  marketCap: MarketFigure;
  /** The DEX pair's fully diluted value, crypto only (a stock token's supply says nothing about the company). */
  fdvUsd: number | null;
}

export type FigureToken = Pick<Token, "chain" | "address" | "assetClass" | "stock" | "market" | "quote" | "marketCheckedAt">;

const blank = (state: FigureState): MarketFigure => ({ value: null, state, source: null, scope: null, asOf: null });
const CAP_MISSING = { off: "cap_off", pending: "pending", unreported: "cap_unreported" } as const;
const newer = (a: MarketFigure, b: MarketFigure) => Date.parse(b.asOf ?? "") > Date.parse(a.asOf ?? "");

/**
 * What the panel shows for a token's price, 24h change, 24h volume and market cap, each with its source and age (pure).
 * - Price: the fresher of the quote and the DEX pair (a tie goes to the quote); a stock's share price comes first whatever its
 *   age, because a thin pool's last trade is not the share's price. The change comes from the price's source.
 * - Volume: the token's DEX volume on its chain (owner's decision 2026-12-19); every venue's volume of the asset only when no pair
 *   is known, labelled as such.
 * - Market cap: the asset's (CoinGecko, or the company's for a stock: SEC EDGAR's shares × the share's price); for crypto without
 *   one the pair's market cap (its FDV stays apart, `fdvUsd`); an ETF has none.
 */
export function marketFigures(t: FigureToken): MarketFigures {
  const kind = assetKindOf(t);
  const shares = kind === "stock" || kind === "etf";
  const m = t.market ?? null;
  const q = t.quote ?? null;
  const dexSource: MarketSource = t.chain === "mock" ? "simulator" : "dexscreener";
  const empty: FigureState = CHAINS[t.chain].testnet ? "testnet" : t.marketCheckedAt || m || q ? "none" : "pending";

  const fromDex = (value: number | null | undefined, venue?: "dex"): MarketFigure | null =>
    m && value != null ? { value, state: "value", source: dexSource, scope: "token", asOf: m.updatedAt, ...(venue && { venue }) } : null;
  const fromQuote = (value: number | null | undefined, venue?: "dex" | "all"): MarketFigure | null =>
    q && value != null ? { value, state: "value", source: q.source, scope: q.scope, asOf: q.asOf, ...(venue && { venue }) } : null;

  // A stock's own quote is the share's (the issuer's API, Pyth): only that one leads its price; a coin's or a token's quote does not.
  const shareQuote = shares && (q?.source === "xstocks" || q?.source === "pyth");
  const qPrice = fromQuote(q?.priceUsd);
  const dPrice = fromDex(m?.priceUsd);
  const price = !qPrice ? dPrice : !dPrice || shareQuote || (!shares && !newer(qPrice, dPrice)) ? qPrice : dPrice;
  const qChange = fromQuote(q?.change24hPct);
  const dChange = fromDex(m?.priceChange24hPct);
  // The price's own source's change; the other's only when it was measured about as recently (never a days-old change next to
  // a fresh price).
  const [own, other] = price === dPrice ? [dChange, qChange] : [qChange, dChange];
  const change = own ?? (other && (!price || Math.abs(Date.parse(other.asOf ?? "") - Date.parse(price.asOf ?? "")) <= MARKET_STALE_MS) ? other : null);

  const volume = fromDex(m?.volume24hUsd, "dex") ?? fromQuote(q?.volume24hUsd, q?.source === "coingecko" ? "all" : "dex");
  // Crypto: the asset's market cap, else the pair's (never its FDV under that name). A stock: the company's only (shares × price).
  const qCap = fromQuote(q?.marketCapUsd);
  const marketCap =
    kind === "etf"
      ? blank("etf")
      : shares
        ? qCap && q?.marketCapSource === "sec-edgar"
          ? { ...qCap, source: q.marketCapSource }
          : blank(q?.marketCapMissing ? CAP_MISSING[q.marketCapMissing] : empty)
        : (qCap ?? fromDex(m?.marketCapUsd));

  return {
    price: price ?? blank(empty),
    change: change ?? blank(empty),
    volume: volume ?? blank(empty),
    marketCap: marketCap ?? blank(empty),
    fdvUsd: shares ? null : (m?.fdvUsd ?? null),
  };
}

export function isStaleFigure(f: Pick<MarketFigure, "asOf">, now = Date.now()): boolean {
  return f.asOf !== null && now - Date.parse(f.asOf) > MARKET_STALE_MS;
}
