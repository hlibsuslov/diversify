import { sharesPerToken, type StockInfo, type Token } from "@diversify/shared";

export const PROVIDER_NAME: Record<StockInfo["provider"], string> = { xstocks: "xStocks", ondo: "Ondo", bstocks: "bStocks", backpack: "Backpack" };

/**
 * Each stock issuer's own page about its tokens, for the owner to read the terms (checked 2026-12-19): xStocks' site, Ondo's Global
 * Markets page, and Binance's announcement of bStocks (BTech Holdings Limited, a Binance affiliate, issues them). Backpack
 * Securities: the page of Sunrise, which lists its tokens (read 2026-12-25); the issuer's own terms were not reachable (ADR 0027).
 */
export const PROVIDER_URL: Record<StockInfo["provider"], string> = {
  xstocks: "https://xstocks.fi",
  ondo: "https://ondo.finance/global-markets",
  bstocks: "https://www.binance.com/en/support/announcement/detail/2c0c92ed15ac42d1b14bb1eac00d22bb",
  backpack: "https://docs.sunrise.xyz/equities/backpack-securities",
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

export { sharesPerToken };

/** The token's premium over the share price, per share, as the engine checks it; null when a price is missing. */
export function stockPremiumPct(token: Pick<Token, "chain" | "stock" | "market">): number | null {
  const shares = sharesPerToken(token);
  const price = token.market?.priceUsd;
  if (!shares || !price) return null;
  return premiumPct(price / shares, token.stock?.referencePriceUsd);
}
