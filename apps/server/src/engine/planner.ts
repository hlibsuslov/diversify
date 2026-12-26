import {
  applyBps,
  type Basket,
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
  type TopUp,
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

/** More than all of a deposit promised: the enabled strategies that take the same asset on one wallet, and their shares together. */
export interface OverAllocation {
  walletId: string;
  /** The asset; "*" for one that no strategy names. */
  asset: string;
  percentBps: number;
  others: StrategyRow[];
}

/**
 * Where this strategy, counted as on, and the enabled ones beside it take more than 100% of the same asset together: each would be
 * credited its share, and the wallet can't back them all. Per asset, with the checks crediting makes (takesDeposit). `also`: assets to
 * look at beside those the strategies name.
 */
export function overAllocations(store: Store, s: StrategyRow, also: readonly string[] = []): OverAllocation[] {
  const out: OverAllocation[] = [];
  for (const walletId of walletsOf(store, s)) {
    const wallet = store.getWallet(walletId);
    const others = store.enabledStrategiesForWallet(walletId).filter((o) => o.id !== s.id);
    if (!wallet || others.length === 0) continue;
    const named = [s, ...others].flatMap((x) => x.triggerAssets.filter((t) => t !== "*").map((t) => normalizeAsset(x.chain, t)));
    const coins = StableCoin.options.flatMap((coin) => laneCoinAddress(wallet.chain, coin) ?? []);
    for (const asset of new Set(["*", ...named, ...coins, ...also])) {
      // An amount every share of at least one basis point takes something of.
      const takes = (x: StrategyRow) => takesDeposit(store, x, wallet, { status: "confirmed", asset, amount: "10000" });
      if (!takes(s)) continue;
      const sharing = others.filter(takes);
      const percentBps = sharing.reduce((n, o) => n + o.percentBps, s.percentBps);
      if (percentBps > 10_000) out.push({ walletId, asset, percentBps, others: sharing });
    }
  }
  return out;
}

/**
 * Whether a strategy takes more of what arrives on its wallets after an edit: a larger share, or a coin it took nothing of. `coins`: the
 * only ones the edit can have changed that for, on a chain; left out, all that either of the two names.
 */
export function takesMore(store: Store, before: StrategyRow, after: StrategyRow, coins?: (chain: ChainKey) => Iterable<string>): boolean {
  if (after.percentBps > before.percentBps) return true;
  const named = (chain: ChainKey): string[] => [
    "*", // a coin nobody names
    NATIVE,
    ...after.triggerAssets.filter((t) => t !== "*").map((t) => normalizeAsset(after.chain, t)),
    ...StableCoin.options.flatMap((coin) => laneCoinAddress(chain, coin) ?? []),
    ...basketTokens(store, before),
  ];
  return walletsOf(store, after).some((id) => {
    const wallet = store.getWallet(id);
    const takes = (s: StrategyRow, asset: string) => wallet !== null && takesDeposit(store, s, wallet, { status: "confirmed", asset, amount: "10000" });
    return wallet !== null && [...(coins ?? named)(wallet.chain)].some((asset) => takes(after, asset) && !takes(before, asset));
  });
}

/** Every wallet a strategy takes deposits on: its own and those of its lanes. */
export const walletsOf = (store: Store, s: StrategyRow): string[] => [...new Set([s.walletId, ...store.lanesOf(s).map((l) => l.walletId)])];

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

/** `atMost`: credits no more than this of the strategy's share. */
function creditStrategy(store: Store, s: StrategyRow, wallet: WalletRow, deposit: DepositRow, atMost?: bigint): boolean {
  // The address may have been another strategy's when this money came (ADR 0014).
  if (!leaseCovers(store.db, s.id, wallet.id, deposit)) return false;
  const lanes = store.lanesOf(s);
  if (lanes.length > 0) return creditLanes(store, s, lanes, wallet, deposit, atMost);
  const share = singleChainShareOf(store, s, deposit);
  if (share === null) return false;
  const amount = atMost !== undefined && atMost < share ? atMost : share;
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
function creditLanes(
  store: Store,
  s: StrategyRow,
  lanes: { chain: ChainKey; walletId: string }[],
  wallet: WalletRow,
  deposit: DepositRow,
  atMost?: bigint,
): boolean {
  const share = laneShareOf(store, s, lanes, wallet, deposit);
  const amount = share !== null && atMost !== undefined && atMost < share ? atMost : share;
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

/** Network fees move between this answer and the deposit: a buy's smallest size is taken this much larger, %. */
const TOP_UP_ROOM_PCT = 5;

/**
 * The deposit that brings `missingUsd` more to a pot that waits for its size: what to send, in `coin`, to the address of the lane on
 * `chain` (the strategy's own on one chain), so that what the split leaves in that pot is enough. Null when no such deposit would be taken.
 */
export function topUpFor(store: Store, s: StrategyRow, chain: ChainKey, coin: StableCoin, wait: { haveUsd: number; needUsd: number }): TopUp | null {
  const lanes = store.lanesOf(s);
  const walletId = lanes.length ? lanes.find((l) => l.chain === chain)?.walletId : s.walletId;
  const wallet = walletId ? store.getWallet(walletId) : null;
  if (!wallet?.enabled || wallet.role !== "deposit" || s.lifecycle !== "active" || !laneCoinsOf(s).has(coin)) return null;
  const missingUsd = wait.needUsd * (1 + TOP_UP_ROOM_PCT / 100) - wait.haveUsd;
  if (!(missingUsd > 0)) return null;
  const { shares, cash } = lanes.length ? depositShares(store, s, lanes, chain) : { shares: [{ chain, bps: 10_000 }], cash: 0 };
  // In millionths of a dollar, split exactly as a deposit is.
  const stays = (cents: number): bigint => {
    const amount = applyBps(BigInt(cents) * 10_000n, s.percentBps);
    const here = splitDeposit(amount, shares, chain).find((p) => p.chain === chain)?.amount ?? 0n;
    return here - (amount * BigInt(cash)) / 10_000n;
  };
  const wanted = BigInt(Math.ceil(missingUsd * 1e6 - 1e-6));
  const bps = ((shares.find((x) => x.chain === chain)?.bps ?? 0) - cash) * s.percentBps;
  if (bps <= 0) return null;
  let cents = Math.max(1, Math.floor((missingUsd * 1e10) / bps), Math.ceil((s.minDepositUsd ?? 0) * 100 - 1e-9));
  while (stays(cents) < wanted) cents++;
  return { chain, address: wallet.address, coin, missingUsd: Math.ceil(missingUsd * 100 - 1e-9) / 100, depositUsd: cents / 100 };
}

function safeActiveBasket(store: Store, s: StrategyRow) {
  try {
    return store.getBasket(activeBasket(s.allocation, new Date()).basketId);
  } catch {
    return null;
  }
}

/**
 * Deposits that arrived while a strategy was still switched off and that it takes a share of: real ones on its wallets made since the
 * strategy was created (and no older than maxAgeSec), not credited to it yet, oldest first. Money that came before the strategy had the
 * wallet is not its (takesDeposit); nor is a deposit of a strategy whose history was erased: who took how much of it is no longer known.
 */
export function missedDeposits(store: Store, s: StrategyRow, createdAt: string, maxAgeSec: number): { wallet: WalletRow; deposit: DepositRow }[] {
  const since = new Date(Math.max(Date.parse(createdAt), Date.now() - maxAgeSec * 1000)).toISOString();
  const out: { wallet: WalletRow; deposit: DepositRow }[] = [];
  // A strategy with lanes takes deposits on the wallet of every lane.
  for (const walletId of walletsOf(store, s)) {
    const wallet = store.getWallet(walletId);
    if (!wallet || wallet.role !== "deposit") continue;
    const ids = store.db
      .prepare(
        `SELECT id FROM deposits d WHERE wallet_id = ? AND status = 'confirmed' AND simulated = 0 AND detected_at >= ?
         AND NOT EXISTS (SELECT 1 FROM erased_deposits e WHERE e.wallet_id = d.wallet_id AND e.tx_hash = d.tx_hash) ORDER BY detected_at, rowid`,
      )
      .all(wallet.id, since) as { id: string }[];
    for (const { id } of ids) {
      const deposit = store.getDeposit(id);
      if (deposit && takesDeposit(store, s, wallet, deposit, deposit) && !store.hasDepositCredit(id, s.id)) out.push({ wallet, deposit });
    }
  }
  return out;
}

/**
 * Whether the wallet's free money of a deposit's coin was used by hand since it arrived: put into a pot, sent, converted or bridged.
 * That may have been the deposit's money, and no record says which part. The balance alone can't tell: it may already hold a newer
 * deposit that the scan has not reached, and that will be credited by itself.
 */
export function usedByHandSince(store: Store, deposit: DepositRow): boolean {
  const seen = Date.parse(deposit.detectedAt);
  const at = {
    wallet: deposit.walletId,
    asset: deposit.asset,
    since: new Date(deposit.blockTime === null ? seen : Math.min(seen, deposit.blockTime)).toISOString(),
  };
  const any = (sql: string) => store.db.prepare(sql).get(at) !== undefined;
  return (
    any(`SELECT 1 FROM credits WHERE wallet_id = :wallet AND asset = :asset AND created_at >= :since AND deposit_id IS NULL AND simulated = 0
           AND (note = 'From wallet balance' OR note LIKE 'One-time run %')`) ||
    any(`SELECT 1 FROM executions WHERE wallet_id = :wallet AND asset_in = :asset AND created_at >= :since AND kind IN ('withdraw', 'manual_buy')
           AND (status NOT IN ('failed', 'skipped', 'cancelled') OR txs <> '[]')
           AND (chain = 'mock' OR NOT ((mode = 'paper' AND status = 'confirmed') OR json_extract(params, '$.runMode') IS 'paper'))`) ||
    any(`SELECT 1 FROM bridge_ops WHERE source_wallet_id = :wallet AND source_asset = :asset AND approved_at >= :since AND kind = 'manual' AND mode = 'live'`)
  );
}

interface LeftDeposits {
  walletId: string;
  asset: string;
  amount: bigint;
  count: number;
}

/**
 * Credits missed deposits when their strategy is turned on, oldest first and only up to what is still free (`free`, base units per
 * wallet and asset, read in the wallet's turn): their money may have been withdrawn, bridged or spent meanwhile, and a credit without
 * money behind it spends the next deposit. For the same reason a deposit whose coin was used by hand since, or that other strategies
 * took a share of, gives no more than what surely remains of it. `left`: what was not credited, per wallet and asset. The unique
 * (deposit, strategy) credit makes this safe to repeat.
 */
export function creditMissedDeposits(
  store: Store,
  s: StrategyRow,
  createdAt: string,
  maxAgeSec: number,
  free: (walletId: string, asset: string) => bigint,
): { credited: number; left: Map<string, LeftDeposits> } {
  const available = new Map<string, bigint>();
  const left = new Map<string, LeftDeposits>();
  let credited = 0;
  for (const { wallet, deposit } of missedDeposits(store, s, createdAt, maxAgeSec)) {
    const key = `${wallet.id}:${deposit.asset}`;
    const share = applyBps(BigInt(deposit.amount), s.percentBps);
    const taken = store.depositCredits(deposit.id).reduce((n, c) => n + BigInt(c.amount), 0n);
    const there = available.get(key) ?? free(wallet.id, deposit.asset);
    const most = usedByHandSince(store, deposit) ? 0n : [share, there, BigInt(deposit.amount) - taken].reduce((a, b) => (a < b ? a : b));
    const amount = most > 0n && creditStrategy(store, s, wallet, deposit, most) ? most : 0n;
    if (amount > 0n) credited++;
    available.set(key, there - amount);
    if (amount < share) {
      const before = left.get(key);
      left.set(key, { walletId: wallet.id, asset: deposit.asset, amount: (before?.amount ?? 0n) + share - amount, count: (before?.count ?? 0) + 1 });
    }
  }
  return { credited, left };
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
    for (const token of tokensOf(basket, lane)) out.add(token);
  }
  return out;
}

/** The same of one basket, saved or not. */
export function tokensOf(basket: Pick<Basket, "chain" | "items">, lane?: ChainKey): Set<string> {
  const out = new Set<string>();
  for (const item of basket.items) {
    if (item.token === CASH) continue;
    const chain = itemChain(item, basket);
    if (lane && chain !== lane) continue;
    out.add(normalizeAsset(chain, item.token));
    // Logical baskets: the alternatives are bought for the item, so they are as much the basket's as the item's own token.
    for (const alt of item.alternatives ?? []) out.add(normalizeAsset(chain, alt));
  }
  return out;
}

/** Whether any basket of this strategy keeps a share in stablecoins. */
export function basketKeepsCash(store: Store, s: { allocation: { mode: string; basketId?: string; basketIds?: string[] } }): boolean {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId!] : (s.allocation.basketIds ?? []);
  return ids.some((id) => store.getBasket(id)?.items.some((item) => item.token === CASH));
}
