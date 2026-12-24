import type { ChainRegistry } from "../chains/registry.ts";
import type { Store, StrategyRow, WalletRow } from "../db/store.ts";
import { walletTurn } from "../lib/wallet-turn.ts";
import type { EventBus } from "../db/events.ts";
import { isClosed } from "./lifecycle.ts";
import type { DepositMonitor } from "./monitor.ts";
import { creditMissedDeposits, missedDeposits, overAllocations, type OverAllocation } from "./planner.ts";
import { addScanGap } from "./scan-gaps.ts";
import { walletClaims } from "./wallet-claims.ts";

/** Turning a strategy on, the same way from the panel, an API key and Telegram. */

export interface SwitchDeps {
  store: Store;
  chains: ChainRegistry;
  bus: EventBus;
  scheduler: { tick(): Promise<void> };
  monitor: Pick<DepositMonitor, "scannedBalance" | "rescan">;
}

/** Turns it on at once, or says why not. The caller then picks up what it missed (pickUpMissed). */
export function switchOn(store: Store, s: StrategyRow): { refused: "closed" } | { refused: "over_allocated"; over: OverAllocation } | null {
  if (isClosed(s)) return { refused: "closed" };
  const over = overAllocations(store, s)[0];
  if (over) return { refused: "over_allocated", over };
  store.transaction(() => {
    store.setStrategyEnabled(s.id, true);
    expectPickUp(store, s.id);
  });
  return null;
}

/** Strategies turned on whose missed deposits are not picked up yet: an engine that stops before it did goes on at its next start. */
export const PICK_UPS_KEY = "switch-on.pick-ups";
const pickUps = (store: Store): string[] => store.getKv<string[]>(PICK_UPS_KEY) ?? [];

/** Written in the transaction that turns the strategy on. */
export function expectPickUp(store: Store, strategyId: string): void {
  store.setKv(PICK_UPS_KEY, [...new Set([...pickUps(store), strategyId])]);
}

function pickedUp(store: Store, strategyId: string): void {
  const all = pickUps(store);
  if (all.includes(strategyId))
    store.setKv(
      PICK_UPS_KEY,
      all.filter((id) => id !== strategyId),
    );
}

/** At the engine's start: what the last one was stopped before. */
export async function resumePickUps(deps: SwitchDeps): Promise<void> {
  for (const id of pickUps(deps.store)) await pickUpMissed(deps, id);
}

/**
 * What of a balance the deposit scan has seen; null when that can't be told. Money that arrived after the scan is a deposit it will credit
 * by itself: taken for an earlier deposit's money, it would be credited twice.
 */
async function seenBalance({ chains, monitor }: SwitchDeps, w: WalletRow, asset: string): Promise<bigint | null> {
  const driver = chains.get(w.chain);
  for (const again of [false, true]) {
    if (again && !(await monitor.rescan(w))) return null;
    const scanned = monitor.scannedBalance(w);
    const balance = await driver.getBalance(w.address, asset);
    // A chain that keeps no such positions is scanned up to its newest block: a scan after the read has seen all of it.
    if (!scanned) return (await monitor.rescan(w)) ? balance : null;
    const seen = await scanned(asset, balance);
    if (seen !== null) return seen < balance ? seen : balance;
  }
  return null;
}

/**
 * Credits the deposits a strategy missed while it was off, in the turns of its wallets: nobody else claims that money meanwhile. The
 * switch itself doesn't wait for this, so one turned off again before its turn came credits nothing.
 */
export async function pickUpMissed(deps: SwitchDeps, strategyId: string): Promise<void> {
  const { store, bus, scheduler } = deps;
  const maxAge = () => store.getSettings().maxDepositAgeSec;
  const pickUp = async () => {
    const off = store.getStrategy(strategyId);
    if (!off?.enabled) return pickedUp(store, strategyId);
    // Only the coins of these deposits are read: a broken token somebody sent to the wallet has no say here. One that can't be read has
    // nothing free. Claims are read on both sides of a balance, and the larger counts: money that settles in between is not free.
    const read = new Map<string, { balance: bigint | null; claimed: bigint }>();
    for (const { wallet, deposit } of missedDeposits(store, off, off.createdAt, maxAge())) {
      const key = `${wallet.id}:${deposit.asset}`;
      if (read.has(key)) continue;
      const claimed = walletClaims(store, wallet.id).get(deposit.asset) ?? 0n;
      const balance = await seenBalance(deps, wallet, deposit.asset).catch(() => null);
      read.set(key, { balance, claimed });
    }
    const s = store.getStrategy(strategyId);
    if (!s?.enabled) return pickedUp(store, strategyId);
    const free = (walletId: string, asset: string): bigint | null => {
      const r = read.get(`${walletId}:${asset}`);
      if (!r || r.balance === null) return null;
      const now = walletClaims(store, walletId).get(asset) ?? 0n;
      return r.balance - (now > r.claimed ? now : r.claimed);
    };
    const { credited, left } = store.transaction(() => {
      const done = creditMissedDeposits(store, s, s.createdAt, maxAge(), (walletId, asset) => free(walletId, asset) ?? 0n);
      // Listed in the books window until the owner uses it: what is free of it now, or no amount when that can't be told.
      for (const { walletId, asset, amount } of done.left.values()) {
        const rest = free(walletId, asset);
        if (rest !== null && rest <= 0n) continue;
        const above = rest === null ? [] : [{ asset, amount: (rest < amount ? rest : amount).toString() }];
        addScanGap(store, { walletId, kind: "left", from: "", to: "", at: Date.now(), above, unclear: rest === null ? [asset] : [] });
      }
      pickedUp(store, strategyId);
      return done;
    });
    if (credited) {
      bus.log("info", "strategies", `Strategy '${s.name}' picked up ${credited} deposit${credited > 1 ? "s" : ""} that arrived while it was off`);
      void scheduler.tick();
    }
    const short = [...left.values()].reduce((n, l) => n + l.count, 0);
    if (short)
      bus.log(
        "warn",
        "strategies",
        `Strategy '${s.name}' could not pick up ${short} earlier deposit${short > 1 ? "s" : ""} in full: that money was used since, or can't be read now. Use 'Use wallet balance' for what is left of it.`,
        { strategyId: s.id },
      );
  };
  const s = store.getStrategy(strategyId);
  if (!s) return pickedUp(store, strategyId);
  // Always in the same order, so two strategies that share wallets never wait for each other.
  const wallets = [...new Set([s.walletId, ...store.lanesOf(s).map((l) => l.walletId)])].sort();
  await wallets.reduceRight((next, id) => () => walletTurn(id, next), pickUp)();
}
