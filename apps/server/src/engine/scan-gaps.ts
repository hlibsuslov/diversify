import type { Store } from "../db/store.ts";

/**
 * Blocks of a wallet that no node keeps any more and whose deposits the balances could not rule out. Written in the transaction that
 * moves the scan past them, and listed with what is stuck (engine/stuck.ts) until the owner takes the money into a strategy or
 * dismisses it: one event is easily missed, and nothing else would ever show a deposit made there.
 */
export interface ScanGap {
  walletId: string;
  from: string;
  to: string;
  at: number;
  /** What the wallet held beyond the books, per asset, in base units; empty when it could not be compared. */
  above: { asset: string; amount: string }[];
}

const KEY = "scan-gaps";

export const scanGaps = (store: Store): ScanGap[] => store.getKv<ScanGap[]>(KEY) ?? [];
/** Names the range too, so that dismissing one the owner saw can't drop a longer one recorded meanwhile. */
export const scanGapId = (g: ScanGap): string => `gap:${g.walletId}:${g.to}`;

/** One gap per wallet: a later one takes the earlier in, since its amounts are of the whole wallet anyway. */
export function addScanGap(store: Store, gap: ScanGap): void {
  const before = scanGaps(store).find((g) => g.walletId === gap.walletId);
  store.setKv(KEY, [
    ...scanGaps(store).filter((g) => g !== before && g.walletId !== gap.walletId),
    before ? { ...gap, from: before.from, at: before.at } : gap,
  ]);
}

export function dismissScanGap(store: Store, id: string): boolean {
  const gaps = scanGaps(store);
  const left = gaps.filter((g) => scanGapId(g) !== id);
  if (left.length < gaps.length) store.setKv(KEY, left);
  return left.length < gaps.length;
}

/** Money of the wallet was taken into a pot: what a gap showed beyond the books is that much less, and a gap with nothing left is done. */
export function takeFromScanGap(store: Store, walletId: string, asset: string, amount: bigint): void {
  const gap = scanGaps(store).find((g) => g.walletId === walletId);
  if (!gap?.above.some((a) => a.asset === asset)) return;
  const above = gap.above.map((a) => (a.asset === asset ? { asset, amount: (BigInt(a.amount) - amount).toString() } : a)).filter((a) => BigInt(a.amount) > 0n);
  const others = scanGaps(store).filter((g) => g.walletId !== walletId);
  store.setKv(KEY, above.length > 0 ? [...others, { ...gap, above }] : others);
}
