import {
  applyBps,
  CASH,
  cashBps,
  type ChainKey,
  itemChain,
  laneCoinAddress,
  type LaneShare,
  laneShares,
  NATIVE,
  normalizeAsset,
  splitDeposit,
  StableCoin,
} from "@diversify/shared";
import { leaseCovers } from "../db/lease-store.ts";
import type { DepositRow, Store, StrategyRow, WalletRow } from "../db/store.ts";
import { activeBasket } from "./allocator.ts";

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

/**
 * Whether a strategy would take a share of this deposit on this wallet if it were on (the same checks crediting makes), whether
 * or not it is on or already credited it. What the panel says of a deposit that landed while the strategy was off. Without `block` the
 * question is about money that would arrive now.
 */
export function takesDeposit(
  store: Store,
  s: StrategyRow,
  wallet: WalletRow,
  deposit: Pick<DepositRow, "status" | "asset" | "amount">,
  block?: Pick<DepositRow, "blockNumber" | "blockTime" | "simulated">,
): boolean {
  if (deposit.status !== "confirmed" || wallet.role !== "deposit") return false;
  if (block && !leaseCovers(store.db, s.id, wallet.id, block)) return false;
  const lanes = store.lanesOf(s);
  if (lanes.length > 0) return laneShareOf(store, s, lanes, wallet, deposit) !== null;
  return s.walletId === wallet.id && singleChainShareOf(store, s, deposit) !== null;
}

/** What a strategy on one chain takes of a deposit; null when it takes none of it. */
function singleChainShareOf(store: Store, s: StrategyRow, deposit: Pick<DepositRow, "status" | "asset" | "amount">): bigint | null {
  if (basketTokens(store, s).has(deposit.asset)) return null; // never re-spend what we accumulate
  const triggers = s.triggerAssets.map((a) => (a === "*" ? a : normalizeAsset(s.chain, a)));
  if (!triggers.includes("*") && !triggers.includes(deposit.asset)) return null;
  // The chain's coin on a strategy wallet pays the network fees. It funds buys only when the strategy names it
  // explicitly; "any token" never includes it, whatever the amount (a fee top-up must not be bought with).
  if (deposit.asset === NATIVE && !triggers.includes(NATIVE)) return null;
  const amount = applyBps(BigInt(deposit.amount), s.percentBps);
  return amount > 0n ? amount : null;
}

function creditStrategy(store: Store, s: StrategyRow, wallet: WalletRow, deposit: DepositRow): boolean {
  // The address may have been another strategy's when this money came (ADR 0014).
  if (!leaseCovers(store.db, s.id, wallet.id, deposit)) return false;
  const lanes = store.lanesOf(s);
  if (lanes.length > 0) return creditLanes(store, s, lanes, wallet, deposit);
  const amount = singleChainShareOf(store, s, deposit);
  if (amount === null) return false;
  return store.addCredit({
    strategyId: s.id,
    walletId: wallet.id,
    depositId: deposit.id,
    asset: deposit.asset,
    amount: amount.toString(),
    simulated: deposit.simulated,
  });
}

/** The stablecoin an asset is on a chain, if it is one of the two that move between chains. */
function laneCoinOf(chain: ChainKey, asset: string): StableCoin | null {
  return StableCoin.options.find((coin) => laneCoinAddress(chain, coin) === asset) ?? null;
}

/** The coins a strategy with lanes takes deposits in: the stablecoins its trigger list names on its own chain, or both for "any token". */
function laneCoinsOf(s: StrategyRow): Set<StableCoin> {
  if (s.triggerAssets.includes("*")) return new Set(StableCoin.options);
  const named = s.triggerAssets.map((t) => laneCoinOf(s.chain, normalizeAsset(s.chain, t)));
  return new Set(named.filter((c): c is StableCoin => c !== null));
}

/**
 * A deposit on one of a strategy's lane wallets, credited in parts in one transaction: the lane's own part as a normal credit,
 * every other lane's part on the same wallet, owed to that lane (reserved_for_lane), which no scheduler spends where the money
 * is. The basket's stablecoin share is nobody's debt: it stays on the wallet the money landed on, as a credit of its own that no
 * lane spends (reserved_for_lane = cash) and that the lane's scheduler books as cash kept. Only USDT and USDC are credited: money
 * moves between chains only as those (AGENTS.md, Money rule 3), so any other asset on a lane wallet is recorded as a deposit and
 * left alone. A deposit already credited, on whatever shares, is never split again.
 */
function creditLanes(store: Store, s: StrategyRow, lanes: { chain: ChainKey; walletId: string }[], wallet: WalletRow, deposit: DepositRow): boolean {
  const amount = laneShareOf(store, s, lanes, wallet, deposit);
  if (amount === null || store.hasDepositCredit(deposit.id, s.id)) return false;
  const { shares, cash } = depositShares(store, s, lanes, wallet.chain);
  const tokensHere = (shares.find((x) => x.chain === wallet.chain)?.bps ?? 0) > cash;
  let credited = false;
  for (const part of splitDeposit(amount, shares, wallet.chain)) {
    const here = part.chain === wallet.chain;
    // The landing part holds the stablecoin share. A lane with no token of the basket keeps all of it: rounding must not strand dust there.
    const kept = here && cash > 0 ? (tokensHere ? (amount * BigInt(cash)) / 10_000n : part.amount) : 0n;
    for (const [amountOf, reservedForLane] of [
      [part.amount - kept, here ? null : part.chain],
      [kept, CASH],
    ] as const) {
      if (amountOf <= 0n) continue;
      const added = store.addCredit({
        strategyId: s.id,
        walletId: wallet.id,
        depositId: deposit.id,
        asset: deposit.asset,
        amount: amountOf.toString(),
        simulated: deposit.simulated,
        reservedForLane,
      });
      credited ||= added;
    }
  }
  return credited;
}

/** What a strategy with lanes takes of a deposit on one of its lane wallets, before the split; null when it takes none of it. */
function laneShareOf(
  store: Store,
  s: StrategyRow,
  lanes: { chain: ChainKey; walletId: string }[],
  wallet: WalletRow,
  deposit: Pick<DepositRow, "status" | "asset" | "amount">,
): bigint | null {
  if (!lanes.some((l) => l.walletId === wallet.id)) return null;
  const coin = laneCoinOf(wallet.chain, deposit.asset);
  if (!coin || !laneCoinsOf(s).has(coin)) return null;
  if (basketTokens(store, s, wallet.chain).has(deposit.asset)) return null;
  const amount = applyBps(BigInt(deposit.amount), s.percentBps);
  return amount > 0n ? amount : null;
}

/**
 * The weight of each lane in the strategy's active basket, and the stablecoin share (`cash`) that the lane the money landed on keeps
 * on top of its own weight. A chain the basket names that the strategy has no wallet on (it can't be paid there) counts as the chain
 * the money landed on; without a basket, or with the strategy's moves between chains off, the deposit stays where it landed.
 */
function depositShares(store: Store, s: StrategyRow, lanes: { chain: ChainKey }[], depositChain: ChainKey): { shares: LaneShare[]; cash: number } {
  const active = safeActiveBasket(store, s);
  if (!active) return { shares: [{ chain: depositChain, bps: 10_000 }], cash: 0 };
  // Moves between chains off (ADR 0011): nothing could ever carry another lane's part there, so there is none.
  if (!s.laneTransfers) return { shares: [{ chain: depositChain, bps: 10_000 }], cash: cashBps(active) };
  const known = new Set(lanes.map((l) => l.chain));
  const shares = new Map<ChainKey, number>();
  for (const x of laneShares(active)) {
    const chain = known.has(x.chain) ? x.chain : depositChain;
    shares.set(chain, (shares.get(chain) ?? 0) + x.bps);
  }
  const cash = cashBps(active);
  if (cash > 0) shares.set(depositChain, (shares.get(depositChain) ?? 0) + cash);
  return { shares: [...shares].map(([chain, bps]) => ({ chain, bps })), cash };
}

function safeActiveBasket(store: Store, s: StrategyRow) {
  try {
    return store.getBasket(activeBasket(s.allocation, new Date()).basketId);
  } catch {
    return null;
  }
}

interface LeftDeposits {
  walletId: string;
  asset: string;
  amount: bigint;
  count: number;
}

/**
 * Deposits that arrived while a strategy was still switched off: when it is turned on, it picks up real deposits to
 * its wallet made since the strategy was created (and no older than maxAgeSec). The unique (deposit, strategy) credit
 * makes this safe to repeat.
 *
 * Deposits the engine had seen when the wallet's balance was last used by hand (a one-time run, "Use wallet balance") are left alone:
 * that money may be the deposit's, and no record says which part. What is left of them is free on the wallet, for the owner to use.
 */
export function creditMissedDeposits(
  store: Store,
  s: StrategyRow,
  createdAt: string,
  maxAgeSec: number,
): { credited: number; left: Map<string, LeftDeposits> } {
  const since = new Date(Math.max(Date.parse(createdAt), Date.now() - maxAgeSec * 1000)).toISOString();
  let credited = 0;
  const left = new Map<string, LeftDeposits>();
  // A strategy with lanes takes deposits on the wallet of every lane.
  for (const walletId of new Set([s.walletId, ...store.lanesOf(s).map((l) => l.walletId)])) {
    const wallet = store.getWallet(walletId);
    if (!wallet || wallet.role !== "deposit") continue;
    const ids = store.db
      .prepare("SELECT id FROM deposits WHERE wallet_id = ? AND status = 'confirmed' AND simulated = 0 AND detected_at >= ? ORDER BY detected_at")
      .all(wallet.id, since) as { id: string }[];
    for (const { id } of ids) {
      const deposit = store.getDeposit(id);
      if (!deposit) continue;
      if (deposit.detectedAt <= (lastFromBalance(store, wallet.id, deposit.asset) ?? "")) {
        if (!takesDeposit(store, s, wallet, deposit, deposit) || store.depositCredits(id).some((c) => c.strategyId === s.id)) continue;
        const key = `${wallet.id}:${deposit.asset}`;
        const before = left.get(key) ?? { walletId: wallet.id, asset: deposit.asset, amount: 0n, count: 0 };
        left.set(key, { ...before, amount: before.amount + BigInt(deposit.amount), count: before.count + 1 });
      } else if (creditStrategy(store, s, wallet, deposit)) credited++;
    }
  }
  return { credited, left };
}

/** When money of this asset was last put into a pot from the wallet's balance, for no deposit (routes-runs.ts, routes-strategies.ts /fund). */
export function lastFromBalance(store: Store, walletId: string, asset: string): string | null {
  const row = store.db
    .prepare(
      `SELECT MAX(created_at) AS at FROM credits WHERE wallet_id = ? AND asset = ? AND deposit_id IS NULL AND simulated = 0
        AND (note = 'From wallet balance' OR note LIKE 'One-time run %')`,
    )
    .get(walletId, asset) as { at: string | null };
  return row.at;
}

/**
 * Every token any basket of this strategy can buy (all rotation slots), each as its own chain names it; with `lane`, only those on
 * that chain. A token's address means a token only on its chain, so callers that hold an address ask for its chain.
 */
export function basketTokens(store: Store, s: { allocation: { mode: string; basketId?: string; basketIds?: string[] } }, lane?: ChainKey): Set<string> {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId!] : (s.allocation.basketIds ?? []);
  const out = new Set<string>();
  for (const id of ids) {
    const basket = store.getBasket(id);
    if (!basket) continue;
    for (const item of basket.items) {
      if (item.token === CASH) continue;
      const chain = itemChain(item, basket);
      if (lane && chain !== lane) continue;
      out.add(normalizeAsset(chain, item.token));
      // Logical baskets: the alternatives are bought for the item, so they are as much the basket's as the item's own token.
      for (const alt of item.alternatives ?? []) out.add(normalizeAsset(chain, alt));
    }
  }
  return out;
}

/** Whether any basket of this strategy keeps a share in stablecoins. */
export function basketKeepsCash(store: Store, s: { allocation: { mode: string; basketId?: string; basketIds?: string[] } }): boolean {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId!] : (s.allocation.basketIds ?? []);
  return ids.some((id) => store.getBasket(id)?.items.some((item) => item.token === CASH));
}
