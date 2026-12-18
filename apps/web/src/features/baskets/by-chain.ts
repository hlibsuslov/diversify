import {
  CASH,
  StableCoin,
  cheapestPath,
  laneCoinAddress,
  lanePaths,
  routeCostUsd,
  type ChainKey,
  type LanePreview,
  type LanePreviewRequest,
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
 * What to ask the lane preview for a typical deposit of `depositUsd` landing on the home chain: the chains' shares of the part that
 * is not kept as cash, scaled to 100% (what rounding leaves goes to the largest). Null when there is nothing to move: one chain,
 * shares not yet complete, or no stablecoin on the home chain.
 */
export function lanePreviewRequest(groups: ChainGroup[], cashBps: number, home: ChainKey, depositUsd: number): LanePreviewRequest | null {
  const lanes = groups.filter((g) => g.bps > 0);
  const invested = TOTAL - cashBps;
  if (lanes.length < 2 || invested <= 0 || !(depositUsd > 0)) return null;
  if (lanes.reduce((s, g) => s + g.bps, 0) !== invested) return null;
  const coin = StableCoin.options.find((c) => laneCoinAddress(home, c) !== null);
  if (!coin) return null;
  const shares = lanes.map((g) => ({ chain: g.chain, bps: Math.floor((g.bps * TOTAL) / invested) }));
  let largest = 0;
  for (let k = 1; k < shares.length; k++) if (shares[k]!.bps > shares[largest]!.bps) largest = k;
  shares[largest]!.bps += TOTAL - shares.reduce((s, x) => s + x.bps, 0);
  const usd = Math.round(((depositUsd * invested) / TOTAL) * 100) / 100;
  if (usd <= 0) return null;
  return { shares, deposit: { chain: home, coin, usd } };
}

export type LaneCost = { kind: "home" } | { kind: "moves"; pct: number } | { kind: "never" };

/**
 * What moving a chain's share costs, % of the whole deposit (cash included): the transfer made now, or, for a share that waits, what
 * it pays once it moves at its minimum (the same arithmetic as the preview's steady cost). Advice only: it never changes a weight.
 */
export function laneCost(preview: LanePreview, chain: ChainKey, depositUsd: number): LaneCost | null {
  if (preview.plan.lanes.some((l) => l.chain === chain && l.local)) return { kind: "home" };
  const move = preview.plan.transfers.find((x) => x.to.chain === chain);
  if (move) return { kind: "moves", pct: (100 * move.costUsd) / depositUsd };
  const wait = preview.plan.waits.find((w) => w.toChain === chain);
  if (!wait) return null;
  if (wait.minTransferUsd === null) return { kind: "never" };
  const best = cheapestPath(lanePaths(preview.routes, wait.from, chain), wait.minTransferUsd);
  if (!best) return { kind: "never" };
  return { kind: "moves", pct: (100 * wait.usd * routeCostUsd(best, wait.minTransferUsd)) / wait.minTransferUsd / depositUsd };
}

/** One deposit, in three parts: what stays on the chain it landed on, what moves now, what waits for later deposits (and from when it moves). */
export function depositSplit(preview: LanePreview, depositUsd: number): { stays: number; moves: number; waits: number; minUsd: number | null } {
  const moves = preview.plan.transfers.reduce((s, x) => s + x.usd, 0);
  const waits = preview.plan.waits.reduce((s, w) => s + w.usd, 0);
  const mins = preview.plan.waits.flatMap((w) => (w.minTransferUsd === null ? [] : [w.minTransferUsd]));
  return { stays: Math.max(0, depositUsd - moves - waits), moves, waits, minUsd: mins.length > 0 ? Math.min(...mins) : null };
}
