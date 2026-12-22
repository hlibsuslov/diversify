import { CHAIN_STABLES, CHAINS, type ChainKey, formatUnits, NATIVE } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/**
 * The pinned stablecoins need no catalog row: a move's messages name them on chains whose catalog never listed them. Decimals
 * as the contracts report them (2026-12-22): 18 for the Binance-Peg USDC and USDT on BNB Smart Chain, 6 elsewhere.
 */
const pinned = (chain: ChainKey, asset: string) => {
  const stable = CHAIN_STABLES[chain].find((s) => s.address === asset);
  return stable ? { symbol: stable.symbol, decimals: chain === "bsc" ? 18 : 6 } : null;
};

/** An amount as a message gives it: whole coins to the last unit (nothing is rounded up into money that isn't there), never raw. */
export function coinText(store: Store, chain: ChainKey, asset: string, amount: bigint | string): string {
  const meta =
    asset === NATIVE ? { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals } : (store.getToken(chain, asset) ?? pinned(chain, asset));
  return meta ? `${formatUnits(amount, meta.decimals, meta.decimals)} ${meta.symbol}` : `an unknown amount of ${asset}`;
}
