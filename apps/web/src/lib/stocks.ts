import type { StockInfo, Token } from "@diversify/shared";

export const PROVIDER_NAME: Record<StockInfo["provider"], string> = { xstocks: "xStocks", ondo: "Ondo", bstocks: "bStocks" };

/**
 * Each stock issuer's own page about its tokens, for the owner to read the terms (checked 2026-12-19): xStocks' site, Ondo's Global
 * Markets page, and Binance's announcement of bStocks (BTech Holdings Limited, a Binance affiliate, issues them).
 */
export const PROVIDER_URL: Record<StockInfo["provider"], string> = {
  xstocks: "https://xstocks.fi",
  ondo: "https://ondo.finance/global-markets",
  bstocks: "https://www.binance.com/en/support/announcement/detail/2c0c92ed15ac42d1b14bb1eac00d22bb",
};

const ISSUER_NAME: Record<string, string> = { ...PROVIDER_NAME, tether: "Tether", paxos: "Paxos", matrixdock: "Matrixdock" };
/** An issuer by the id the catalog and the placement data use: the stock issuers and the metal issuers (COMMODITY_TOKENS). */
export const issuerName = (id: string | null): string | null => (id ? (ISSUER_NAME[id] ?? id) : null);

export const isStock = (t: Pick<Token, "assetClass"> | undefined | null): boolean => t?.assetClass === "stock";

/** DEX price against the underlying share's reference price, in percent. Positive = the token trades above the share. */
export function premiumPct(dexPriceUsd: number | null | undefined, referenceUsd: number | null | undefined): number | null {
  if (!dexPriceUsd || !referenceUsd) return null;
  return ((dexPriceUsd - referenceUsd) / referenceUsd) * 100;
}

/**
 * How many shares one token counts as, by the rule the engine's premium check uses (TokenCatalog.stockReference): EVM
 * xStocks fold the multiplier into balances (1), Ondo on EVM has no source for it (1), Solana tokens and bStocks keep raw
 * balances (the multiplier; ADR 0010), and a bStock without one is unknown.
 */
export function sharesPerToken(token: Pick<Token, "chain" | "stock">): number | null {
  const s = token.stock;
  if (!s) return null;
  if (s.provider === "bstocks") return s.multiplier;
  return token.chain === "solana" ? (s.multiplier ?? 1) : 1;
}

/** The token's premium over the share price, per share, as the engine checks it; null when a price is missing. */
export function stockPremiumPct(token: Pick<Token, "chain" | "stock" | "market">): number | null {
  const shares = sharesPerToken(token);
  const price = token.market?.priceUsd;
  if (!shares || !price) return null;
  return premiumPct(price / shares, token.stock?.referencePriceUsd);
}
