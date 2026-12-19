import type { MarketSource, Token } from "./api.ts";
import { CHAINS } from "./chains.ts";
import { assetKindOf } from "./placement.ts";

/** A figure older than this is shown with its age. CoinGecko is swept every 30 min and held tokens' pairs every 10 min. */
export const MARKET_STALE_MS = 60 * 60_000;

/**
 * Why a figure has or lacks a value: `value`; `pending` (no source asked yet); `none` (asked, no source has it); `etf` (a fund has
 * no market cap); `testnet` (test networks have no market).
 */
export type FigureState = "value" | "pending" | "none" | "etf" | "testnet";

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
const newer = (a: MarketFigure, b: MarketFigure) => Date.parse(b.asOf ?? "") > Date.parse(a.asOf ?? "");

/**
 * What the panel shows for a token's price, 24h change, 24h volume and market cap, each with its source and age (pure).
 * - Price: the fresher of the asset quote and the DEX pair (a tie goes to the quote); a stock's share price comes first whatever
 *   its age, because a thin pool's last trade is not the share's price. The change comes from the same source as the price.
 * - Volume: the token's DEX volume on its chain (owner's decision 2026-12-19); every venue's volume of the asset only when no pair
 *   is known, labelled as such.
 * - Market cap: the asset's (CoinGecko, or the company's for a stock); for crypto without one the pair's market cap or FDV; an ETF
 *   has none.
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

  const qPrice = fromQuote(q?.priceUsd);
  const dPrice = fromDex(m?.priceUsd);
  const price = !qPrice ? dPrice : !dPrice || shares || !newer(qPrice, dPrice) ? qPrice : dPrice;
  const qChange = fromQuote(q?.change24hPct);
  const dChange = fromDex(m?.priceChange24hPct);
  const change = price && price === dPrice ? (dChange ?? qChange) : (qChange ?? dChange);

  const volume = fromDex(m?.volume24hUsd, "dex") ?? fromQuote(q?.volume24hUsd, q?.source === "coingecko" ? "all" : "dex");
  const marketCap = kind === "etf" ? blank("etf") : (fromQuote(q?.marketCapUsd) ?? (shares ? null : (fromDex(m?.marketCapUsd) ?? fromDex(m?.fdvUsd))));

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
