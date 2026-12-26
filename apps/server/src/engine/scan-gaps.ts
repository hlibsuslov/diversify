import { BRIDGE_STATES, BRIDGE_TRANSITIONS } from "@diversify/shared";
import { listBridgeOps, type BridgeOpRow } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";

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
  /** Assets where that can't be told: unreadable, or an open trade explains part of it. null: no asset could be compared. */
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

/** Drops one coin of a gap; false when there is none (any more). */
export function dismissScanGap(store: Store, id: string): boolean {
  const gaps = scanGaps(store);
  const left = gaps.map((g) => ({
    ...g,
    above: g.above.filter((a) => scanGapId(g, a.asset) !== id),
    unclear: g.unclear.filter((a) => scanGapId(g, a) !== id),
  }));
  if (!left.some((g, i) => g.above.length + g.unclear.length < gaps[i]!.above.length + gaps[i]!.unclear.length)) return false;
  save(store, left);
  return true;
}

/** The wallet is removed: nobody looks at what is left on it any more. */
export const dropScanGaps = (store: Store, walletId: string): void =>
  save(
    store,
    scanGaps(store).filter((g) => g.walletId !== walletId),
  );

/** Money of the wallet was taken into a pot: it comes off what was beyond the books once, from the oldest gap first. */
export function takeFromScanGap(store: Store, walletId: string, asset: string, amount: bigint): void {
  let rest = amount;
  const left = scanGaps(store)
    .sort((a, b) => a.at - b.at)
    .map((g) => {
      if (g.walletId !== walletId) return g;
      const above = g.above.flatMap((a) => {
        if (a.asset !== asset) return [a];
        const taken = rest < BigInt(a.amount) ? rest : BigInt(a.amount);
        rest -= taken;
        return taken === BigInt(a.amount) ? [] : [{ asset, amount: (BigInt(a.amount) - taken).toString() }];
      });
      return { ...g, above };
    });
  if (rest !== amount) save(store, left);
}

/**
 * The live transfer between chains this wallet is a side of and that is not over, if any. Its payout or refund may be in blocks nobody
 * can read, where no balance tells it from a deposit: until it is delivered, failed or settled, the scan doesn't leave blocks out.
 */
export function openMoveOn(store: Store, walletId: string): BridgeOpRow | undefined {
  const states = BRIDGE_STATES.filter((s) => BRIDGE_TRANSITIONS[s].length > 0);
  return listBridgeOps(store, { states, limit: 1_000 }).find((op) => op.mode === "live" && (op.sourceWalletId === walletId || op.destWalletId === walletId));
}
