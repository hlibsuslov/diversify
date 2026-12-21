import { DirectUnsupportedError, type ChainDriver, type PreparedTx, type SwapBuildOptions, type SwapQuote, type SwapQuoteRequest } from "../chains/types.ts";

/** Uniswap-style V3 routers check what the pool paid out; vaults accept only these (every hop is checked against its pool's TWAP). */
export const V3_DEXES: SwapQuote["dex"][] = ["uniswap-v3", "pancake-v3"];
/** V2 routers check the recipient's own balance gain, so a token whose transfers take a fee can still be delivered through them. */
export const V2_DEXES: SwapQuote["dex"][] = ["uniswap-v2", "pancake-v2"];

export interface DirectRouteRequest {
  wallet: string;
  recipient: string;
  /** The quote request the first quote came from, without a DEX filter. */
  quoteRequest: Omit<SwapQuoteRequest, "dexes">;
  /** The owner pinned a DEX: that one or none. */
  pinned: boolean;
  fee?: SwapBuildOptions;
  /** Whether a V2 quote passes the same guards as the first one (price impact, liquidity). Nothing is signed or recorded by asking. */
  accept: (alternative: SwapQuote) => boolean | Promise<boolean>;
}

export interface DirectRoute {
  quote: SwapQuote;
  txs: PreparedTx[];
}

/**
 * Builds the swap that pays `recipient` itself. A V3 route can refuse (a token the owner of which can change its transfer rules:
 * a proxy, an owner-controlled fee) while a V2 pool of the same token can pay safely, so when the DEX is not pinned the buy is
 * quoted again through the chain's V2 routers and used if that route passes the normal guards. Anything else that can't be
 * delivered directly throws DirectUnsupportedError with the first route's reason, for the owner's policy to decide.
 */
export async function buildDirectRoute(driver: ChainDriver, quote: SwapQuote, req: DirectRouteRequest): Promise<DirectRoute> {
  try {
    return { quote, txs: await driver.buildSwap(quote, req.wallet, req.recipient, req.fee) };
  } catch (err) {
    if (!(err instanceof DirectUnsupportedError) || req.pinned || !V3_DEXES.includes(quote.dex)) throw err;
    const alternative = await driver.quote({ ...req.quoteRequest, dexes: V2_DEXES }).catch(() => null);
    if (!alternative || alternative.expectedOut <= 0n || !(await req.accept(alternative))) throw err;
    try {
      return { quote: alternative, txs: await driver.buildSwap(alternative, req.wallet, req.recipient, req.fee) };
    } catch (second) {
      if (second instanceof DirectUnsupportedError) throw err;
      throw second;
    }
  }
}
