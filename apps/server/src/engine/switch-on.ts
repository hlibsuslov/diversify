import type { ChainRegistry } from "../chains/registry.ts";
import type { Store, StrategyRow } from "../db/store.ts";
import { walletTurn } from "../lib/wallet-turn.ts";
import type { EventBus } from "./events.ts";
import { isClosed } from "./lifecycle.ts";
import { creditMissedDeposits, missedDeposits, overAllocations, type OverAllocation } from "./planner.ts";
import { walletClaims } from "./wallet-claims.ts";

/** Turning a strategy on, the same way from the panel, an API key and Telegram. */

export interface SwitchDeps {
  store: Store;
  chains: ChainRegistry;
  bus: EventBus;
  scheduler: { tick(): Promise<void> };
}

/** Turns it on at once, or says why not. The caller then picks up what it missed (pickUpMissed). */
export function switchOn(store: Store, s: StrategyRow): { refused: "closed" } | { refused: "over_allocated"; over: OverAllocation } | null {
  if (isClosed(s)) return { refused: "closed" };
  const over = overAllocations(store, s)[0];
  if (over) return { refused: "over_allocated", over };
  store.setStrategyEnabled(s.id, true);
  return null;
}

/**
 * Credits the deposits a strategy missed while it was off, in the turns of its wallets: nobody else claims that money meanwhile. The
 * switch itself doesn't wait for this, so one turned off again before its turn came credits nothing.
 */
export async function pickUpMissed({ store, chains, bus, scheduler }: SwitchDeps, strategyId: string): Promise<void> {
  const maxAge = () => store.getSettings().maxDepositAgeSec;
  const pickUp = async () => {
    const off = store.getStrategy(strategyId);
    if (!off?.enabled) return;
    // Only the coins of these deposits are read: a broken token somebody sent to the wallet has no say here. One that can't be read has
    // nothing free. Claims are read on both sides of a balance, and the larger counts: money that settles in between is not free.
    const read = new Map<string, { balance: bigint; claimed: bigint }>();
    for (const { wallet, deposit } of missedDeposits(store, off, off.createdAt, maxAge())) {
      const key = `${wallet.id}:${deposit.asset}`;
      if (read.has(key)) continue;
      const claimed = walletClaims(store, wallet.id).get(deposit.asset) ?? 0n;
      const balance = await chains
        .get(wallet.chain)
        .getBalance(wallet.address, deposit.asset)
        .catch(() => 0n);
      read.set(key, { balance, claimed });
    }
    const s = store.getStrategy(strategyId);
    if (!s?.enabled) return;
    const { credited, left } = store.transaction(() =>
      creditMissedDeposits(store, s, s.createdAt, maxAge(), (walletId, asset) => {
        const r = read.get(`${walletId}:${asset}`);
        const now = walletClaims(store, walletId).get(asset) ?? 0n;
        return r ? r.balance - (now > r.claimed ? now : r.claimed) : 0n;
      }),
    );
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
  if (!s) return;
  // Always in the same order, so two strategies that share wallets never wait for each other.
  const wallets = [...new Set([s.walletId, ...store.lanesOf(s).map((l) => l.walletId)])].sort();
  await wallets.reduceRight((next, id) => () => walletTurn(id, next), pickUp)();
}
