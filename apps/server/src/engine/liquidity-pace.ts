import type { Store } from "../db/store.ts";

/**
 * A thin token is bought in slices (docs/adr/0004-thin-tokens-buy-in-slices.md): after a buy cut to the measured depth, what is kept
 * for the token waits this long before the next slice, so the pool's price settles back (arbitrage) and a slice isn't quoted against
 * the price the previous one left. Only the token's kept money waits; the strategy's other buys go on.
 */
export const LIQUIDITY_PACE_MS = 30 * 60_000;

const keyOf = (strategyId: string, chain: string, token: string) => `liquidity-pace:${strategyId}:${chain}:${token}`;

export function markSliceBought(store: Store, strategyId: string, chain: string, token: string, now = Date.now()): void {
  store.setKv(keyOf(strategyId, chain, token), { until: now + LIQUIDITY_PACE_MS });
}

/** Until when the token's kept money waits after a slice, ms; null when it does not wait. */
export function sliceWaitsUntil(store: Store, strategyId: string, chain: string, token: string, now = Date.now()): number | null {
  const pace = store.getKv<{ until: number }>(keyOf(strategyId, chain, token));
  return pace !== null && pace.until > now ? pace.until : null;
}

/** Whether the token's kept money still waits after a slice. */
export function sliceWaiting(store: Store, strategyId: string, chain: string, token: string, now = Date.now()): boolean {
  return sliceWaitsUntil(store, strategyId, chain, token, now) !== null;
}
