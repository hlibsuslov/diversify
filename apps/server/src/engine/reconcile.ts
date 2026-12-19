import { CASH, type ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { ExecutionRow, Store } from "../db/store.ts";
import type { EventBus } from "./events.ts";
import { isStable } from "./prices.ts";
import { isPotFunded, potAmount, settleSentWithdrawal, settleUnspent, spendState, unbackedAmount } from "./settlement.ts";
import { committedFeeOf, committedOf, UNRESOLVED_WITHDRAWAL } from "./withdrawals.ts";
import { splitAmount } from "./allocator.ts";
import { redactSecrets } from "../lib/redact.ts";

/**
 * Reconciliation: checks every strategy's books (real money only) against the identity
 *
 *   deposited + transferred in = available + ignored + spent + in flight + kept as cash + unbacked + orphaned
 *                                + transferred out + released + withdrawn + unexplained
 *
 * per input asset, where deposited is what deposits and wallet fundings credited to the pot, available the open credits,
 * ignored the dust set aside, spent what confirmed buys paid, in flight what open buys hold, kept as cash the stablecoin share
 * a batch left in the wallet, unbacked what the pot claimed beyond the wallet's balance, and orphaned what a settled buy
 * neither spent nor gave back (the leak this engine had before settlement.ts). Unexplained is whatever is left: a batch whose
 * buys don't add up to what it consumed (older rows whose amount was cut before the pot amount was recorded).
 *
 * The report reads only. A repair is planned from it (orphaned buys only: provably unspent and never returned) and applied
 * only with the owner's confirmation; it writes credits back to the pot and never touches anything on chain.
 */

export interface LegAudit {
  executionId: string;
  strategyId: string;
  batchId: string | null;
  kind: string;
  status: string;
  asset: string;
  assetOut: string | null;
  planned: string;
  spent: string;
  returned: string;
  unbacked: string;
  inFlight: string;
  orphaned: string;
  /** Why this buy can't be settled yet (a transaction that may still land), or null. */
  uncertain: string | null;
  txHash: string | null;
  error: string | null;
  createdAt: string;
}

export interface AssetLedger {
  asset: string;
  deposited: string;
  available: string;
  ignored: string;
  spent: string;
  inFlight: string;
  cashKept: string;
  unbacked: string;
  orphaned: string;
  /** Returned to the pot by settled buys: already counted in available (or spent again by later batches). */
  returned: string;
  transferredIn: string;
  transferredOut: string;
  released: string;
  /** Bought into this asset by the pot's conversions for a stock buy (see engine/conversion.ts). */
  convertedIn: string;
  /** Sent off the wallet by withdrawals the owner confirmed with the master password (ADR 0006), net of their change. */
  withdrawn: string;
  unexplained: string;
}

export interface StrategyReconciliation {
  strategyId: string;
  name: string;
  chain: ChainKey;
  walletId: string;
  assets: AssetLedger[];
  /** Settled buys whose money is neither spent nor back in the pot: what a repair returns. */
  orphans: LegAudit[];
  /** Buys with a transaction whose outcome isn't known yet: settled by the executor, never by a repair. */
  uncertain: LegAudit[];
  balanced: boolean;
}

export interface WalletCheck {
  walletId: string;
  chain: ChainKey;
  asset: string;
  /** What the pots of every strategy of the wallet claim (available plus in flight). */
  claimed: string;
  balance: string | null;
  /** Claimed beyond the balance (0 when covered); null when the balance could not be read. */
  shortfall: string | null;
  error: string | null;
}

export interface ReconciliationReport {
  generatedAt: string;
  strategies: StrategyReconciliation[];
  wallets: WalletCheck[];
  balanced: boolean;
}

export interface RepairItem {
  executionId: string;
  strategyId: string;
  asset: string;
  amount: string;
  reason: string;
}

export interface RepairResult {
  dryRun: boolean;
  items: RepairItem[];
  /** Orphans left alone, and why. */
  skipped: { executionId: string; reason: string }[];
  applied: number;
}

const ACTIVE = new Set(["pending", "quoted", "simulated", "signed", "submitted", "held"]);
const TERMINAL_UNCONFIRMED = new Set(["failed", "skipped", "cancelled"]);

function audit(store: Store, e: ExecutionRow): LegAudit {
  const planned = potAmount(e);
  const unbacked = unbackedAmount(e);
  const returned = BigInt(store.returnedCredit(e.id)?.amount ?? "0");
  const spend = spendState(e);
  let spent = 0n;
  let inFlight = 0n;
  let orphaned = 0n;
  let uncertain: string | null = null;
  if (ACTIVE.has(e.status)) inFlight = planned;
  else if (spend.kind === "uncertain") {
    uncertain = spend.reason;
    inFlight = planned;
  } else {
    spent = spend.amount;
    const left = planned - unbacked - spent - returned;
    if (left > 0n && (TERMINAL_UNCONFIRMED.has(e.status) || e.status === "confirmed")) orphaned = left;
  }
  return {
    executionId: e.id,
    strategyId: e.strategyId!,
    batchId: e.batchId,
    kind: e.kind,
    status: e.status,
    asset: e.assetIn,
    assetOut: e.assetOut,
    planned: planned.toString(),
    spent: spent.toString(),
    returned: returned.toString(),
    unbacked: unbacked.toString(),
    inFlight: inFlight.toString(),
    orphaned: orphaned.toString(),
    uncertain,
    txHash: e.txHash,
    error: e.error,
    createdAt: e.createdAt,
  };
}

interface Bucket {
  deposited: bigint;
  available: bigint;
  ignored: bigint;
  spent: bigint;
  inFlight: bigint;
  cashKept: bigint;
  unbacked: bigint;
  orphaned: bigint;
  returned: bigint;
  consumed: bigint;
  transferredIn: bigint;
  transferredOut: bigint;
  released: bigint;
  convertedIn: bigint;
  withdrawn: bigint;
}
const emptyBucket = (): Bucket => ({
  deposited: 0n,
  available: 0n,
  ignored: 0n,
  spent: 0n,
  inFlight: 0n,
  cashKept: 0n,
  unbacked: 0n,
  orphaned: 0n,
  returned: 0n,
  consumed: 0n,
  transferredIn: 0n,
  transferredOut: 0n,
  released: 0n,
  convertedIn: 0n,
  withdrawn: 0n,
});

interface CreditDbRow {
  asset: string;
  amount: string;
  deposit_id: string | null;
  source_execution_id: string | null;
  source_batch_id: string | null;
  source_strategy_id: string | null;
  converted_from: string | null;
  batch_id: string | null;
}

export function reconcileStrategy(store: Store, strategyId: string): StrategyReconciliation | null {
  const s = store.getStrategy(strategyId);
  if (!s) return null;
  const buckets = new Map<string, Bucket>();
  const bucket = (asset: string) => {
    const found = buckets.get(asset);
    if (found) return found;
    const b = emptyBucket();
    buckets.set(asset, b);
    return b;
  };

  const credits = store.db
    .prepare(
      "SELECT asset, amount, deposit_id, source_execution_id, source_batch_id, source_strategy_id, converted_from, batch_id FROM credits WHERE strategy_id = ? AND simulated = 0",
    )
    .all(strategyId) as unknown as CreditDbRow[];
  for (const c of credits) {
    const b = bucket(c.asset);
    const amount = BigInt(c.amount);
    // Money a buy gave back, or a batch kept for a token, came out of the pot before: only the rest came in from outside.
    // What a conversion bought came in as this asset (its input left the pot as that buy's spend).
    if (c.converted_from !== null) b.convertedIn += amount;
    else if (c.source_strategy_id !== null) b.transferredIn += amount;
    else if (c.source_execution_id === null && c.source_batch_id === null) b.deposited += amount;
    // A withdrawal's change, or what one that sent nothing gave back: out of the withdrawn part again (ADR 0006).
    if (c.source_execution_id?.startsWith("withdraw-")) b.withdrawn -= amount;
    if (c.batch_id === null) b.available += amount;
    else if (c.batch_id.startsWith("ignored:")) b.ignored += amount;
    else if (c.batch_id.startsWith("transfer:")) b.transferredOut += amount;
    else if (c.batch_id.startsWith("released:")) b.released += amount;
    else if (c.batch_id.startsWith("withdraw"))
      b.withdrawn += amount; // withdraw:<id>, and withdraw-fee:<id> (a reverted transfer's fee)
    else b.consumed += amount;
  }

  const legs = (
    store.db
      .prepare("SELECT id FROM executions WHERE strategy_id = ? AND kind IN ('auto_buy', 'gas_topup') AND parent_id IS NULL ORDER BY created_at")
      .all(strategyId) as { id: string }[]
  )
    .map((r) => store.getExecution(r.id)!)
    .filter((e) => isPotFunded(e) && e.params.simulated !== true);
  const orphans: LegAudit[] = [];
  const uncertain: LegAudit[] = [];
  const plannedByBatch = new Map<string, Map<string, bigint>>();
  for (const e of legs) {
    const a = audit(store, e);
    const b = bucket(e.assetIn);
    b.spent += BigInt(a.spent);
    b.inFlight += BigInt(a.inFlight);
    b.unbacked += BigInt(a.unbacked);
    b.orphaned += BigInt(a.orphaned);
    b.returned += BigInt(a.returned);
    if (BigInt(a.orphaned) > 0n) orphans.push(a);
    if (a.uncertain) uncertain.push(a);
    if (e.batchId) {
      const m = plannedByBatch.get(e.batchId) ?? new Map<string, bigint>();
      m.set(e.assetIn, (m.get(e.assetIn) ?? 0n) + potAmount(e));
      plannedByBatch.set(e.batchId, m);
    }
  }

  // A withdrawal that took this strategy's credits and ended unconfirmed without giving them back (ADR 0006): repaired like a buy,
  // with expiredVerified when its transfer was given up as expired. It spans the strategies it took from; a repair settles it once.
  const withdrawals = store.db
    .prepare(`SELECT DISTINCT e.id FROM executions e JOIN credits c ON c.batch_id = 'withdraw:' || e.id WHERE c.strategy_id = ? AND ${UNRESOLVED_WITHDRAWAL}`)
    .all(strategyId) as { id: string }[];
  for (const { id } of withdrawals) {
    const e = store.getExecution(id)!;
    const spend = spendState(e);
    const a = {
      ...audit(store, e),
      strategyId,
      planned: (committedOf(e) ?? committedFeeOf(e))?.amount ?? "0",
      returned: "0",
      unbacked: "0",
      inFlight: "0",
      orphaned: "0",
    };
    if (spend.kind === "uncertain") uncertain.push({ ...a, uncertain: spend.reason });
    else if (spend.amount === 0n) orphans.push({ ...a, uncertain: null, orphaned: a.planned });
  }

  // What each batch consumed and did not hand to a buy: the stablecoin share kept as cash, worked out exactly as the batch split it.
  const batches = store.db.prepare("SELECT id FROM batches WHERE strategy_id = ?").all(strategyId) as { id: string }[];
  for (const { id } of batches) {
    const batch = store.getBatch(id);
    if (!batch || batch.plan.simulated) continue;
    const pot = (batch.plan as { pot?: Record<string, string> }).pot ?? {};
    // A lane's batch was made on that lane's chain: its stablecoins are that chain's.
    const chain = batch.plan.lane ?? s.chain;
    for (const [asset, amount] of Object.entries(pot)) {
      if (!isStable(chain, asset)) continue;
      const parts = splitAmount(BigInt(amount), batch.plan.legs ?? []);
      (batch.plan.legs ?? []).forEach((leg, i) => {
        if (leg.token === CASH && parts[i]! > 0n) bucket(asset).cashKept += parts[i]!;
      });
    }
  }

  let balanced = true;
  const assets: AssetLedger[] = [];
  for (const [asset, b] of buckets) {
    // The money of this asset that left the pot and is accounted for by a buy, a cash share or a set-aside.
    const accounted = b.available + b.ignored + b.spent + b.inFlight + b.cashKept + b.unbacked + b.orphaned + b.transferredOut + b.released + b.withdrawn;
    const unexplained = b.deposited + b.transferredIn + b.convertedIn - accounted;
    if (unexplained !== 0n || b.orphaned > 0n) balanced = false;
    assets.push({
      asset,
      deposited: b.deposited.toString(),
      available: b.available.toString(),
      ignored: b.ignored.toString(),
      spent: b.spent.toString(),
      inFlight: b.inFlight.toString(),
      cashKept: b.cashKept.toString(),
      unbacked: b.unbacked.toString(),
      orphaned: b.orphaned.toString(),
      returned: b.returned.toString(),
      transferredIn: b.transferredIn.toString(),
      transferredOut: b.transferredOut.toString(),
      released: b.released.toString(),
      convertedIn: b.convertedIn.toString(),
      withdrawn: b.withdrawn.toString(),
      unexplained: unexplained.toString(),
    });
  }
  return { strategyId, name: s.name, chain: s.chain, walletId: s.walletId, assets, orphans, uncertain, balanced };
}

/** The wallet and chain an asset of a strategy is on: the strategy's own, unless it has lanes and its credits or buys of the asset are elsewhere. */
function walletOfAsset(
  store: Store,
  r: Pick<StrategyReconciliation, "strategyId" | "walletId" | "chain">,
  asset: string,
): { walletId: string; chain: ChainKey } {
  if (store.lanesOf({ id: r.strategyId, chain: r.chain, walletId: r.walletId }).length === 0) return { walletId: r.walletId, chain: r.chain };
  const row = (store.db.prepare("SELECT wallet_id FROM credits WHERE strategy_id = ? AND asset = ? LIMIT 1").get(r.strategyId, asset) ??
    store.db.prepare("SELECT wallet_id FROM executions WHERE strategy_id = ? AND asset_in = ? LIMIT 1").get(r.strategyId, asset)) as
    | { wallet_id: string }
    | undefined;
  const wallet = row ? store.getWallet(row.wallet_id) : null;
  return wallet ? { walletId: wallet.id, chain: wallet.chain } : { walletId: r.walletId, chain: r.chain };
}

/** The books of every strategy, and (with `chains`) whether each wallet holds what its pots claim. */
export async function reconcile(store: Store, chains?: ChainRegistry): Promise<ReconciliationReport> {
  const strategies = store
    .listStrategies()
    .map((s) => reconcileStrategy(store, s.id))
    .filter((r): r is StrategyReconciliation => r !== null);
  const wallets: WalletCheck[] = [];
  if (chains) {
    const claims = new Map<string, { walletId: string; chain: ChainKey; asset: string; claimed: bigint }>();
    for (const r of strategies) {
      for (const a of r.assets) {
        // A strategy with lanes has its money on several wallets: an asset's claim is on the wallet its credits and buys are on.
        const at = walletOfAsset(store, r, a.asset);
        const k = `${at.walletId}:${a.asset}`;
        const c = claims.get(k) ?? { walletId: at.walletId, chain: at.chain, asset: a.asset, claimed: 0n };
        c.claimed += BigInt(a.available) + BigInt(a.inFlight);
        claims.set(k, c);
      }
    }
    for (const c of claims.values()) {
      if (c.claimed === 0n) continue;
      const wallet = store.getWallet(c.walletId);
      if (!wallet) continue;
      try {
        const balance = await chains.get(c.chain).getBalance(wallet.address, c.asset);
        const shortfall = c.claimed > balance ? c.claimed - balance : 0n;
        wallets.push({ ...c, claimed: c.claimed.toString(), balance: balance.toString(), shortfall: shortfall.toString(), error: null });
      } catch (err) {
        wallets.push({
          ...c,
          claimed: c.claimed.toString(),
          balance: null,
          shortfall: null,
          error: redactSecrets(err instanceof Error ? err.message : String(err)),
        });
      }
    }
  }
  const balanced = strategies.every((s) => s.balanced) && wallets.every((w) => w.shortfall === null || w.shortfall === "0");
  return { generatedAt: new Date().toISOString(), strategies, wallets, balanced };
}

/**
 * Plans (dryRun) or applies the return of orphaned money to the pots. Each orphan is checked again inside the transaction that
 * returns it: still settled, still unreturned, and nothing of it can still land. Returning is idempotent (one credit per buy).
 * `only` limits it to the buys the owner picked from the dry run.
 */
export function repairOrphans(
  store: Store,
  bus: EventBus | null,
  opts: { dryRun: boolean; strategyId?: string; only?: readonly string[]; expiredVerified?: readonly string[]; sentVerified?: readonly string[] },
): RepairResult {
  const verified = new Set(opts.expiredVerified ?? []);
  const sentVerified = new Set(opts.sentVerified ?? []);
  const items: RepairItem[] = [];
  const skipped: { executionId: string; reason: string }[] = [];
  const ids = opts.strategyId ? [opts.strategyId] : store.listStrategies().map((s) => s.id);
  const picked = opts.only ? new Set(opts.only) : null;
  for (const id of ids) {
    const r = reconcileStrategy(store, id);
    if (!r) continue;
    // A settled buy whose swap was given up as expired: returned only when the owner verified it never landed.
    for (const u of r.uncertain) {
      if (picked && !picked.has(u.executionId)) continue;
      // A withdrawal of strategies' money is also settled by the owner when one of its transactions landed but it isn't confirmed (a
      // contract wallet's withdrawal of several): sent (its credits stay taken) or nothing sent (they come back).
      const withdrawal = u.kind === "withdraw";
      const settled =
        ["failed", "skipped", "cancelled"].includes(u.status) &&
        (u.uncertain?.includes("given up as expired") || (withdrawal && u.uncertain?.includes("landed")));
      if (!settled) continue;
      const sent = withdrawal && sentVerified.has(u.executionId);
      if (!verified.has(u.executionId) && !sent) {
        const how = withdrawal ? "expiredVerified (nothing was sent) or sentVerified (it was sent)" : "expiredVerified";
        skipped.push({ executionId: u.executionId, reason: `${u.uncertain}; then repair it with ${how}` });
        continue;
      }
      if (sent) {
        items.push({
          executionId: u.executionId,
          strategyId: u.strategyId,
          asset: u.asset,
          amount: "0",
          reason: `reconciliation: withdrawal ${u.executionId} verified by the owner as sent`,
        });
        continue;
      }
      const left = BigInt(u.planned) - BigInt(u.unbacked) - BigInt(u.returned);
      if (left > 0n) {
        items.push({
          executionId: u.executionId,
          strategyId: u.strategyId,
          asset: u.asset,
          amount: left.toString(),
          reason: `reconciliation: expired swap of ${u.executionId} verified by the owner as never landed`,
        });
      }
    }
    for (const o of r.orphans) {
      if (picked && !picked.has(o.executionId)) continue;
      items.push({
        executionId: o.executionId,
        strategyId: o.strategyId,
        asset: o.asset,
        amount: o.orphaned,
        reason: `reconciliation: ${o.status} ${o.kind} ${o.executionId} neither spent nor returned`,
      });
    }
  }
  if (opts.dryRun) return { dryRun: true, items, skipped, applied: 0 };
  let applied = 0;
  const done: RepairItem[] = [];
  const once = new Set<string>();
  for (const item of items) {
    if (once.has(item.executionId)) continue;
    once.add(item.executionId);
    const result = store.transaction(() => {
      const e = store.getExecution(item.executionId);
      if (!e) return "the buy no longer exists";
      if (ACTIVE.has(e.status)) return `the buy is ${e.status} again`;
      if (store.hasReturnedCredit(e.id)) return "already returned";
      if (e.kind === "withdraw" && sentVerified.has(e.id)) return settleSentWithdrawal(store, e);
      const settled = settleUnspent(store, e, item.reason, { expiredVerified: verified.has(e.id) });
      return settled.returned > 0n ? settled.returned : (settled.held ?? "nothing to return");
    });
    if (typeof result === "string") skipped.push({ executionId: item.executionId, reason: result });
    else {
      applied++;
      done.push({ ...item, amount: result.toString() });
    }
  }
  if (bus && applied > 0) {
    bus.log("warn", "reconcile.repair", `Reconciliation returned the money of ${applied} buy(s) to their pots`, {
      items: done.map((d) => ({ executionId: d.executionId, strategyId: d.strategyId, asset: d.asset, amount: d.amount })),
    });
  }
  return { dryRun: false, items: done, skipped, applied };
}
