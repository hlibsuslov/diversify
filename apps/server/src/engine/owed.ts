import { CASH } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";

/**
 * Catch-up off splits every batch by the weights and keeps no memory of what it bought: a token the fee floor left out of a
 * batch would be left out of the next one too. What each token is owed is kept here, per strategy, in USD (see owedAfter in
 * allocator.ts). Only real money counts: simulated deposits never read or change it.
 */
const key = (strategyId: string) => `owed:${strategyId}`;

export function readOwed(store: Store, strategyId: string): Map<string, number> {
  return new Map(Object.entries(store.getKv<Record<string, number>>(key(strategyId)) ?? {}));
}

export function writeOwed(store: Store, strategyId: string, owed: Map<string, number>): void {
  store.setKv(key(strategyId), Object.fromEntries(owed));
}

/**
 * A batch's buy went back to the pot unbought: its token is owed what the buy was planned to spend, so it goes first next
 * time. Call it inside the transaction that returns the money.
 */
export function oweReturned(store: Store, e: ExecutionRow): void {
  const plannedUsd = e.params.plannedUsd;
  if (e.kind !== "auto_buy" || !e.strategyId || !e.assetOut || typeof plannedUsd !== "number" || !(plannedUsd > 0)) return;
  if (store.getStrategy(e.strategyId)?.catchUpBps !== 0) return;
  // The leg's token as the basket names it: the "keep in stablecoins" share is bought as the chain's stablecoin.
  const token = e.params.cash === true ? CASH : typeof e.params.legToken === "string" ? e.params.legToken : e.assetOut;
  const owed = readOwed(store, e.strategyId);
  owed.set(token, (owed.get(token) ?? 0) + plannedUsd);
  writeOwed(store, e.strategyId, owed);
}
