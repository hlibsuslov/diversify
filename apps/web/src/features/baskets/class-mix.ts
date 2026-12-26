import type { Token } from "@diversify/shared";
import { isStock } from "@/lib/stocks";

/** Summary of a basket's asset classes. */
export function classMix(tokens: Token[]): { stocks: number; crypto: number; mixed: boolean; hasStocks: boolean } {
  const stocks = tokens.filter(isStock).length;
  const crypto = tokens.length - stocks;
  return { stocks, crypto, mixed: stocks > 0 && crypto > 0, hasStocks: stocks > 0 };
}
