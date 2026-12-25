/**
 * A strategy that asked for it lets a scheduled batch wait for a cheaper network fee on a chain where gas is a visible part of a buy
 * (ADR 0025; evm-cheaper-buys.md, 4.4 step 3). Only a batch on its own schedule is held: a run the owner or a key asks for, a manual buy,
 * a transfer between lanes, a send and a withdrawal never read this. The rule is gas-history.ts gasWait; here is what it is given.
 */
import { CHAINS, firstMinuteWhere } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store, StrategyRow } from "../db/store.ts";
import { gasSamples, type GasWait, gasWait } from "./gas-history.ts";

/** Since when a lane's batch has been ready and held, epoch ms. Kept in the database, so a restart starts no new wait. */
const waitKey = (lane: string) => `gasWait:${lane}`;

/** A stock leg is bought at least this long before its session ends: the buy, its retries and a slice after it need the time. */
const BEFORE_CLOSE_MS = 30 * 60_000;

/**
 * The last moment a batch with stock legs may be held to: half an hour before the session they would be bought in ends (this one, or the
 * next when the market is closed now). A batch is never held from an open market into a closed one.
 */
export function beforeMarketCloses(open: (at: Date) => boolean, now: Date): number {
  const starts = open(now) ? now : firstMinuteWhere(now, open);
  return firstMinuteWhere(starts, (at) => !open(at)).getTime() - BEFORE_CLOSE_MS;
}

/**
 * Whether the batch a lane is about to buy waits. `lastBatchAt`: the lane's last batch, which ends the wait before it. `stocksOpen`: set
 * when the batch buys stocks, the sessions they may be bought in.
 */
export function gasHold(
  deps: { store: Store; chains: ChainRegistry },
  s: StrategyRow,
  lane: string,
  o: { lastBatchAt: number | null; stocksOpen: ((at: Date) => boolean) | null; now?: number },
): GasWait | null {
  const hours = s.gasWaitHours ?? 0;
  if (!(hours > 0) || CHAINS[s.chain].costlyGas !== true) return null;
  const now = o.now ?? Date.now();
  const stored = deps.store.getKv<{ since: number }>(waitKey(lane))?.since;
  // A wait belongs to one batch: after a batch of the lane, or stamped ahead of the clock, it starts over.
  const since = stored !== undefined && stored <= now && stored > (o.lastBatchAt ?? 0) ? stored : now;
  const read = deps.chains.get(s.chain).lastBaseFee?.();
  const wait = gasWait(gasSamples(deps.store, s.chain), {
    now,
    since,
    maxHours: hours,
    latest: o.stocksOpen ? beforeMarketCloses(o.stocksOpen, new Date(now)) : null,
    read: read ? { at: read.at, gwei: Number(read.wei) / 1e9 } : null,
  });
  // Written once, when the wait begins: the moment it ends never moves later.
  if (wait && since !== stored) deps.store.setKv(waitKey(lane), { since });
  return wait;
}
