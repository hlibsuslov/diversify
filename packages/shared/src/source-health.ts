import { z } from "zod";

/** The lists the asset catalog is built from, each with how often it is read. */
export const CatalogSource = z.enum(["coingecko", "xstocks", "ondo", "bstocks", "backpack", "funds"]);
export type CatalogSource = z.infer<typeof CatalogSource>;

export const CATALOG_SOURCE_NAME: Record<CatalogSource, string> = {
  coingecko: "CoinGecko",
  xstocks: "xStocks",
  ondo: "Ondo",
  bstocks: "bStocks",
  backpack: "Backpack Securities",
  funds: "Nasdaq Trader",
};

/**
 * How long a source that failed is left alone: 5 minutes, doubling to 6 hours. Soon after the first failure (a 429, a timeout), and
 * rarely while it stays down: one CoinGecko try is five requests and 4 MB.
 */
export function sourceRetryMs(failures: number): number {
  return Math.min(5 * 60_000 * 2 ** (Math.max(1, failures) - 1), 6 * 3_600_000);
}
/** A person's Sync and a restart don't wait for that, but never ask again sooner than this after a failed try. */
export const SOURCE_RETRY_NOW_MS = 60_000;
