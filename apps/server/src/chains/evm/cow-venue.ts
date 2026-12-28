import { COW_VENUE, NATIVE } from "@diversify/shared";
import type { ReadOnlyQuote } from "../types.ts";
import { COW_NATIVE, COW_NETWORK, CowApiError, type CowApiClient } from "./cow-api.ts";
import { toAddress } from "./math.ts";

/**
 * CoW Protocol as a price to compare with, on Ethereum and BNB Chain (docs/design/liquidity-providers.md, phase 1). Its solvers reach market
 * makers that no pool shows, for tokenized stocks above all. There is no way to buy through it here: an order is a message the wallet signs
 * and a solver settles, and nothing in the engine signs one. So the quote is never `executable`, whatever the settings say, and what it may
 * count as is decided where our own price is known (engine/tradability.ts).
 */
export async function cowPrice(
  client: CowApiClient | null,
  chainId: number,
  req: { assetIn: string; assetOut: string; amountIn: bigint },
): Promise<ReadOnlyQuote[]> {
  // The native coin can't be sold through a signed order, only its wrapped token.
  if (client === null || COW_NETWORK[chainId] === undefined || req.assetIn === NATIVE || req.assetIn === req.assetOut || req.amountIn <= 0n) return [];
  const none = { source: COW_VENUE, router: null, priceImpactBps: null, executable: false };
  try {
    const sellToken = toAddress(req.assetIn);
    const buyToken = req.assetOut === NATIVE ? null : toAddress(req.assetOut);
    const quote = await client.quote({ chainId, sellToken, buyToken, amount: req.amountIn });
    const asked = same(quote.sellToken, sellToken) && same(quote.buyToken, buyToken ?? COW_NATIVE) && quote.amountIn === req.amountIn && quote.amountOut > 0n;
    if (!asked) return [{ ...none, amountOut: null, error: "CoW Protocol answered for a different swap than requested" }];
    return [{ ...none, amountOut: quote.amountOut, error: null, verified: quote.verified }];
  } catch (err) {
    const unavailable = err instanceof CowApiError && err.transient;
    return [{ ...none, amountOut: null, error: err instanceof Error ? err.message : String(err), ...(unavailable ? { unavailable: true } : {}) }];
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
