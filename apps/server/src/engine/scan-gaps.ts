import type { Store } from "../db/store.ts";
import { holdKey, laneHolds } from "./lane-holds.ts";

/**
 * Money on a wallet that no record explains, listed with what is stuck (engine/stuck.ts) coin by coin until the owner takes it into a
 * strategy or dismisses it: one event is easily missed, and nothing else would ever show it. Two kinds:
 *
 *  - blocks no node keeps any more, whose deposits the balances could not rule out; written in the transaction that moves the scan on;
 *  - `left`: deposits a strategy did not pick up when it was turned on, because the balance was used by hand since (creditMissedDeposits).
 */
export interface ScanGap {
  walletId: string;
  kind?: "left";
  /** The blocks; empty for `left`. */
  from: string;
  to: string;
  at: number;
  /** What the wallet held beyond the books, per asset, in base units. */
  above: { asset: string; amount: string }[];
  /** Assets where that can't be told: unreadable, or an open trade or transfer explains part of it. null: no asset could be compared. */
  unclear: (string | null)[];
}

const KEY = "scan-gaps";

export const scanGaps = (store: Store): ScanGap[] => store.getKv<ScanGap[]>(KEY) ?? [];
/** Names the coin and the range, so that dismissing what the owner saw can drop neither another coin nor a longer range recorded meanwhile. */
export const scanGapId = (g: Pick<ScanGap, "walletId" | "kind" | "to">, asset: string | null): string =>
  `${g.kind ?? "gap"}:${g.walletId}:${g.to}:${asset ?? ""}`;

const save = (store: Store, gaps: ScanGap[]): void =>
  store.setKv(
    KEY,
    gaps.filter((g) => g.above.length > 0 || g.unclear.length > 0),
  );

/** One of each kind per wallet: a later one takes the earlier in. Its amounts are of the whole wallet; what it could not compare stays. */
export function addScanGap(store: Store, gap: ScanGap): void {
  const same = (g: ScanGap) => g.walletId === gap.walletId && g.kind === gap.kind;
  const before = scanGaps(store).find(same);
  const compared = (asset: string | null) =>
    gap.kind === undefined && !gap.unclear.includes(null) ? true : gap.above.some((a) => a.asset === asset) || gap.unclear.includes(asset);
  save(store, [
    ...scanGaps(store).filter((g) => !same(g)),
    before
      ? {
          ...gap,
          from: before.from,
          at: before.at,
          above: [...before.above.filter((a) => !compared(a.asset)), ...gap.above],
          unclear: [...before.unclear.filter((a) => !compared(a)), ...gap.unclear],
        }
      : gap,
  ]);
}

/** Drops one coin of a gap. Not while a transfer between chains may have been paid there: that is what the gap keeps from being spent. */
export function dismissScanGap(store: Store, id: string): "done" | "not_found" | "transfer_open" {
  for (const g of scanGaps(store)) {
    const asset = [...g.above.map((a) => a.asset), ...g.unclear].find((a) => scanGapId(g, a) === id);
    if (asset === undefined) continue;
    const holds = laneHolds(store);
    if (g.kind === undefined && (asset === null ? [...holds].some((k) => k.startsWith(holdKey(g.walletId, ""))) : holds.has(holdKey(g.walletId, asset))))
      return "transfer_open";
    save(
      store,
      scanGaps(store).map((x) =>
        x.walletId === g.walletId && x.kind === g.kind
          ? { ...x, above: x.above.filter((a) => a.asset !== asset), unclear: x.unclear.filter((a) => a !== asset) }
          : x,
      ),
    );
    return "done";
  }
  return "not_found";
}

/** Money of the wallet was taken into a pot: what was beyond the books is that much less, and a gap with nothing left is done. */
export function takeFromScanGap(store: Store, walletId: string, asset: string, amount: bigint): void {
  const gaps = scanGaps(store);
  if (!gaps.some((g) => g.walletId === walletId && g.above.some((a) => a.asset === asset))) return;
  save(
    store,
    gaps.map((g) =>
      g.walletId !== walletId
        ? g
        : {
            ...g,
            above: g.above.map((a) => (a.asset === asset ? { asset, amount: (BigInt(a.amount) - amount).toString() } : a)).filter((a) => BigInt(a.amount) > 0n),
          },
    ),
  );
}

/** Whether what this wallet holds of the asset may include money that arrived in blocks nobody could read. */
export const gapUnclear = (store: Store, walletId: string, asset: string): boolean =>
  scanGaps(store).some((g) => g.kind === undefined && g.walletId === walletId && (g.unclear.includes(asset) || g.unclear.includes(null)));
