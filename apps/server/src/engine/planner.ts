import { applyBps, CASH, NATIVE, normalizeAsset } from "@diversify/shared";
import type { DepositRow, Store, StrategyRow, WalletRow } from "../db/store.ts";

/**
 * Puts each matching strategy's share of a stored deposit into that strategy's pot. Runs inside the
 * same DB transaction that stored the deposit, so a crash can never leave a deposit recorded but
 * unplanned; the UNIQUE (deposit, strategy) index makes it impossible to credit a deposit twice.
 * Spending the pot is the scheduler's job.
 */
export function planDeposit(store: Store, wallet: WalletRow, deposit: DepositRow): number {
  if (deposit.status !== "confirmed" || wallet.role !== "deposit") return 0;
  let credited = 0;
  for (const s of store.enabledStrategiesForWallet(wallet.id)) if (creditStrategy(store, s, wallet, deposit)) credited++;
  return credited;
}

function creditStrategy(store: Store, s: StrategyRow, wallet: WalletRow, deposit: DepositRow): boolean {
  if (basketTokens(store, s).has(deposit.asset)) return false; // never re-spend what we accumulate
  const triggers = s.triggerAssets.map((a) => (a === "*" ? a : normalizeAsset(s.chain, a)));
  if (!triggers.includes("*") && !triggers.includes(deposit.asset)) return false;
  // The chain's coin on a strategy wallet pays the network fees. It funds buys only when the strategy names it
  // explicitly; "any token" never includes it, whatever the amount (a fee top-up must not be bought with).
  if (deposit.asset === NATIVE && !triggers.includes(NATIVE)) return false;
  const amount = applyBps(BigInt(deposit.amount), s.percentBps);
  if (amount <= 0n) return false;
  return store.addCredit({
    strategyId: s.id,
    walletId: wallet.id,
    depositId: deposit.id,
    asset: deposit.asset,
    amount: amount.toString(),
    simulated: deposit.simulated,
  });
}

/**
 * Deposits that arrived while a strategy was still switched off: when it is turned on, it picks up real deposits to
 * its wallet made since the strategy was created (and no older than maxAgeSec). The unique (deposit, strategy) credit
 * makes this safe to repeat.
 */
export function creditMissedDeposits(store: Store, s: StrategyRow, createdAt: string, maxAgeSec: number): number {
  const wallet = store.getWallet(s.walletId);
  if (!wallet || wallet.role !== "deposit") return 0;
  const since = new Date(Math.max(Date.parse(createdAt), Date.now() - maxAgeSec * 1000)).toISOString();
  const ids = store.db
    .prepare("SELECT id FROM deposits WHERE wallet_id = ? AND status = 'confirmed' AND simulated = 0 AND detected_at >= ? ORDER BY detected_at")
    .all(wallet.id, since) as { id: string }[];
  let credited = 0;
  for (const { id } of ids) {
    const deposit = store.getDeposit(id);
    if (deposit && creditStrategy(store, s, wallet, deposit)) credited++;
  }
  return credited;
}

/** Every token any basket of this strategy can buy (all rotation slots). */
export function basketTokens(
  store: Store,
  s: { chain: Parameters<typeof normalizeAsset>[0]; allocation: { mode: string; basketId?: string; basketIds?: string[] } },
): Set<string> {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId!] : (s.allocation.basketIds ?? []);
  const out = new Set<string>();
  for (const id of ids) {
    for (const item of store.getBasket(id)?.items ?? []) {
      if (item.token === CASH) continue;
      out.add(normalizeAsset(s.chain, item.token));
      // Logical baskets: the alternatives are bought for the item, so they are as much the basket's as the item's own token.
      for (const alt of item.alternatives ?? []) out.add(normalizeAsset(s.chain, alt));
    }
  }
  return out;
}

/** Whether any basket of this strategy keeps a share in stablecoins. */
export function basketKeepsCash(store: Store, s: { allocation: { mode: string; basketId?: string; basketIds?: string[] } }): boolean {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId!] : (s.allocation.basketIds ?? []);
  return ids.some((id) => store.getBasket(id)?.items.some((item) => item.token === CASH));
}
