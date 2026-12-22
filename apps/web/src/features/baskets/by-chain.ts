import {
  CASH,
  StableCoin,
  cheapestPath,
  laneCoinAddress,
  lanePaths,
  normalizeAsset,
  routeCostUsd,
  smallestTransferUsd,
  type ChainKey,
  type LanePreview,
  type LanePreviewRequest,
  type LaneAsset,
} from "@diversify/shared";
import { TOTAL, type WeightRow } from "./weight-math";

/** One chain of the basket as the engine placed it: its share and the rows bought there (with their place in the form). */
export interface ChainGroup {
  chain: ChainKey;
  bps: number;
  rows: { row: WeightRow; i: number }[];
}

/**
 * The editor's rows grouped by the chain each token is bought on, the basket's own chain first, then in the order the rows name them.
 * The stablecoin share is no chain's: it stays wherever a deposit lands, so it is returned apart.
 */
export function groupByChain(rows: readonly WeightRow[], home: ChainKey): { groups: ChainGroup[]; cashBps: number } {
  const groups: ChainGroup[] = [{ chain: home, bps: 0, rows: [] }];
  let cashBps = 0;
  rows.forEach((row, i) => {
    if (row.token === CASH) {
      cashBps += row.bps;
      return;
    }
    const chain = row.chain ?? home;
    let group = groups.find((g) => g.chain === chain);
    if (!group) {
      group = { chain, bps: 0, rows: [] };
      groups.push(group);
    }
    group.bps += row.bps;
    group.rows.push({ row, i });
  });
  return { groups: groups.filter((g) => g.rows.length > 0), cashBps };
}

/**
 * The stablecoin deposits come in, as the strategies on this basket take them (their trigger lists on its chain, as the engine reads
 * them): the one coin they all name, else none ("any token", both coins, or no strategy yet). USDT and USDC have routes of their own.
 */
export function depositCoin(home: ChainKey, triggerLists: readonly (readonly string[])[]): StableCoin | undefined {
  const coins = new Set<StableCoin>();
  for (const list of triggerLists) {
    if (list.includes("*")) return undefined;
    for (const asset of list) {
      const coin = StableCoin.options.find((c) => laneCoinAddress(home, c) === normalizeAsset(home, asset));
      if (coin) coins.add(coin);
    }
  }
  return coins.size === 1 ? [...coins][0] : undefined;
}

/**
 * What to ask the lane preview for `usd` landing on the home chain: the chains' shares of the part that is not kept as cash, scaled to
 * 100% (what rounding leaves goes to the largest). A basket whose every token is on one other chain moves all of that part there.
 * Null when nothing moves (the home chain alone), the shares are not complete yet, or the home chain has no such stablecoin.
 */
export function lanePreviewRequest(groups: ChainGroup[], cashBps: number, home: ChainKey, usd: number, coin?: StableCoin): LanePreviewRequest | null {
  const lanes = groups.filter((g) => g.bps > 0);
  const invested = TOTAL - cashBps;
  if (lanes.length === 0 || (lanes.length === 1 && lanes[0]!.chain === home) || invested <= 0 || !(usd > 0)) return null;
  if (lanes.reduce((s, g) => s + g.bps, 0) !== invested) return null;
  const on = coin ?? StableCoin.options.find((c) => laneCoinAddress(home, c) !== null);
  if (!on || !laneCoinAddress(home, on)) return null;
  const shares = lanes.map((g) => ({ chain: g.chain, bps: Math.floor((g.bps * TOTAL) / invested) }));
  let largest = 0;
  for (let k = 1; k < shares.length; k++) if (shares[k]!.bps > shares[largest]!.bps) largest = k;
  shares[largest]!.bps += TOTAL - shares.reduce((s, x) => s + x.bps, 0);
  const part = Math.round(((usd * invested) / TOTAL) * 100) / 100;
  if (part <= 0) return null;
  return { shares, deposit: { chain: home, coin: on, usd: part } };
}

/** `live`: priced on a route the lane funder runs; otherwise on a route this engine only prices. */
export type LaneCost = { kind: "home" } | { kind: "moves"; pct: number; live: boolean } | { kind: "never" };

/**
 * What moving a chain's share costs, % of the whole amount (cash included), as the lane funder would move it: on the routes it runs
 * (only priced ones when none reaches the chain, and then said so), once the owed sum reaches the smallest transfer within the fee
 * limit (owed money pools, so one fee covers several deposits). Advice only: it never changes a weight, and whether money moves at
 * all is the cross-chain switches' call.
 */
export function laneCost(preview: LanePreview, chain: ChainKey, usd: number): LaneCost | null {
  if (preview.plan.lanes.some((l) => l.chain === chain && l.local)) return { kind: "home" };
  const owed = preview.plan.transfers.find((x) => x.to.chain === chain) ?? preview.plan.waits.find((w) => w.toChain === chain);
  if (!owed) return null;
  const move = transferFor(preview, owed, chain);
  if (!move) return { kind: "never" };
  return { kind: "moves", pct: (100 * owed.usd * move.feeUsd) / move.sizeUsd / usd, live: move.live };
}

/** The one transfer that would carry `owed`: at the smallest size within the limit, or all of it when that is more. Null: none ever is. */
function transferFor(preview: LanePreview, owed: { from: LaneAsset; usd: number }, chain: ChainKey): { sizeUsd: number; feeUsd: number; live: boolean } | null {
  const all = lanePaths(preview.routes, owed.from, chain);
  const runnable = all.filter((p) => p.executable);
  const paths = runnable.length > 0 ? runnable : all;
  const min = smallestTransferUsd(paths, preview.maxFeePct);
  if (min === null) return null;
  const sizeUsd = Math.max(owed.usd, min);
  const best = cheapestPath(paths, sizeUsd);
  return best && { sizeUsd, feeUsd: routeCostUsd(best, sizeUsd), live: runnable.length > 0 };
}

/**
 * What one deposit's share for `chain` means if it is moved for the owner: how many such deposits make a transfer and what that
 * transfer costs. Null when nothing is owed to the chain.
 */
export function moveEstimate(
  preview: LanePreview,
  chain: ChainKey,
): { kind: "moves"; shareUsd: number; deposits: number; feeUsd: number } | { kind: "never"; shareUsd: number } | null {
  const owed = preview.plan.transfers.find((x) => x.to.chain === chain) ?? preview.plan.waits.find((w) => w.toChain === chain);
  if (!owed || !(owed.usd > 0)) return null;
  const move = transferFor(preview, owed, chain);
  if (!move) return { kind: "never", shareUsd: owed.usd };
  return { kind: "moves", shareUsd: owed.usd, deposits: Math.ceil(move.sizeUsd / owed.usd - 1e-9), feeUsd: move.feeUsd };
}

/** One amount in two parts: what stays on the chain it landed on (its chain's share and the cash), and what is owed to other chains. */
export function depositSplit(preview: LanePreview, usd: number): { stays: number; owed: number } {
  const owed = preview.plan.transfers.reduce((s, x) => s + x.usd, 0) + preview.plan.waits.reduce((s, w) => s + w.usd, 0);
  return { stays: Math.max(0, usd - owed), owed };
}
