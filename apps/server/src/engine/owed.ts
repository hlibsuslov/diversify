import { CASH } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";

/**
 * Catch-up off splits every batch by the weights and keeps no memory of what it bought: a token the fee floor left out of a
 * batch would be left out of the next one too. What each token is owed is kept here, per strategy, in USD (see owedAfter in
 * allocator.ts). Only real money counts: simulated deposits never read or change it.
 */
const key = (owner: string) => `owed:${owner}`;

/**
 * What each token is owed is kept per lane: `owner` is the strategy's id, plus the chain for a lane other than its own (laneKey in
 * engine/lanes.ts), so a lane never reads or clears another lane's debts. A strategy on one chain has the one key it always had.
 */
export function readOwed(store: Store, owner: string): Map<string, number> {
  return new Map(Object.entries(store.getKv<Record<string, number>>(key(owner)) ?? {}));
}

export function writeOwed(store: Store, owner: string, owed: Map<string, number>): void {
  store.setKv(key(owner), Object.fromEntries(owed));
}

/**
 * A batch's buy went back to the pot unbought: its token is owed what the buy was planned to spend, so it goes first next
 * time. Call it inside the transaction that returns the money.
 */
export function oweReturned(store: Store, e: ExecutionRow): void {
  const plannedUsd = e.params.plannedUsd;
  if (e.kind !== "auto_buy" || !e.strategyId || !e.assetOut || typeof plannedUsd !== "number" || !(plannedUsd > 0)) return;
  const strategy = store.getStrategy(e.strategyId);
  if (strategy?.catchUpBps !== 0) return;
  // The lane the buy was made on: a buy on another chain than the strategy's own was a lane's.
  const owner = e.chain === strategy.chain ? e.strategyId : `${e.strategyId}:${e.chain}`;
  // The leg's token as the basket names it: the "keep in stablecoins" share is bought as the chain's stablecoin.
  const token = e.params.cash === true ? CASH : typeof e.params.legToken === "string" ? e.params.legToken : e.assetOut;
  const owed = readOwed(store, owner);
  owed.set(token, (owed.get(token) ?? 0) + plannedUsd);
  writeOwed(store, owner, owed);
}
