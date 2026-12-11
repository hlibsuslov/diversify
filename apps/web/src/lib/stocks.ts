import type { StockInfo, Token } from "@diversify/shared";

export const PROVIDER_NAME: Record<StockInfo["provider"], string> = { xstocks: "xStocks", ondo: "Ondo", bstocks: "bStocks" };

export const isStock = (t: Pick<Token, "assetClass"> | undefined | null): boolean => t?.assetClass === "stock";

/** DEX price against the underlying share's reference price, in percent. Positive = the token trades above the share. */
export function premiumPct(dexPriceUsd: number | null | undefined, referenceUsd: number | null | undefined): number | null {
  if (!dexPriceUsd || !referenceUsd) return null;
  return ((dexPriceUsd - referenceUsd) / referenceUsd) * 100;
}
