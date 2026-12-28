import { type ChainKey, laneCoinAddress, laneShares, splitDeposit, StableCoin } from "@diversify/shared";
import type { CreditRow, Store, StrategyRow } from "../db/store.ts";
import { activeBasket } from "./allocator.ts";
import { isShut, isSingle, pointAt } from "./lane-netting.ts";
import { depositOnlyChains } from "./lanes.ts";

/**
 * Money on a chain the strategy only takes deposits on (ADR 0031) can be spent nowhere but on the chains it buys on. A deposit is split
 * for them when it lands (planner.ts). What is there without an owner all the same is given one here: a deposit that came while moves
 * between chains were off, wallet money put into the pot by hand, a share whose chain has left the basket since. Books only: nothing is
 * signed, and the lane funder moves it later under the same switches, limits and approval as any owed money.
 */

/** The weights of the active basket's chains that the strategy has a wallet on, as shares of all of it. The stablecoin share is left out: it was set aside when the money landed. */
function targetsOf(store: Store, s: StrategyRow): { chain: ChainKey; bps: number }[] {
  const basket = store.getBasket(activeBasket(s.allocation, new Date()).basketId);
  const lanes = new Set(store.lanesOf(s).map((l) => l.chain));
  return basket ? laneShares(basket).filter((x) => x.bps > 0 && lanes.has(x.chain)) : [];
}

/** Shares scaled to 100%; what rounding leaves goes to the largest. */
function toWhole(shares: { chain: ChainKey; bps: number }[]): { chain: ChainKey; bps: number }[] {
  const total = shares.reduce((sum, x) => sum + x.bps, 0);
  const scaled = shares.map((x) => ({ chain: x.chain, bps: Math.floor((x.bps * 10_000) / total) }));
  const largest = scaled.reduce((best, x) => (x.bps > best.bps ? x : best));
  largest.bps += 10_000 - scaled.reduce((sum, x) => sum + x.bps, 0);
  return scaled;
}

/** Makes one open credit owed to the chains it is for. False when none can take it: it stays where it is, and can be withdrawn. */
function owe(store: Store, c: CreditRow, from: ChainKey, targets: { chain: ChainKey; bps: number }[]): boolean {
  const label = (store.db.prepare("SELECT reserved_for_lane AS lane FROM credits WHERE id = ?").get(c.id) as { lane: string | null }).lane;
  const open = targets.filter((x) => !isShut(store, c, x.chain));
  if (open.length === 0) return false;
  if (isSingle(store, c.id)) {
    pointAt(store, c.id, null, label, open.reduce((best, x) => (x.bps > best.bps ? x : best)).chain);
    return true;
  }
  const parts = splitDeposit(BigInt(c.amount), toWhole(open), from);
  parts.forEach((p, i) => pointAt(store, c.id, i < parts.length - 1 ? p.amount : null, label, p.chain));
  return parts.length > 0;
}

/** Only USDT and USDC move between chains; any other coin would be owed to a chain it can never reach. */
const moves = (chain: ChainKey, asset: string): boolean => StableCoin.options.some((coin) => laneCoinAddress(chain, coin) === asset);

/** Sets a strategy's own money on its deposit-only chains aside for the chains it buys on. Returns how many credits; nothing while its moves are off. */
export function owePots(store: Store, s: StrategyRow): number {
  const chains = s.laneTransfers ? depositOnlyChains(store, s) : [];
  const wallets = new Map(store.lanesOf(s).flatMap((l) => (chains.includes(l.chain) ? [[l.walletId, l.chain] as const] : [])));
  if (wallets.size === 0) return 0;
  return store.transaction(() => {
    const own = store.openCredits(s.id).filter((c) => {
      const chain = wallets.get(c.walletId);
      return chain !== undefined && c.reservedForLane === null && c.reservedFor === null && moves(chain, c.asset);
    });
    const targets = own.length > 0 ? targetsOf(store, s) : [];
    return own.filter((c) => owe(store, c, wallets.get(c.walletId)!, targets)).length;
  });
}
