import { createHash } from "node:crypto";
import { itemChain, normalizeAsset, pricingPolicyOf, type ChainKey, type ExecutionStatus } from "@diversify/shared";
import type { CreditRow, ExecutionRow, Store, StoredPlan, StrategyRow } from "../db/store.ts";
import { cooldownKey } from "./lanes.ts";
import { isPotFunded, settleUnspent } from "./settlement.ts";

/**
 * A plan belongs to the configuration it was made with.
 *
 * A batch writes down a fingerprint of the strategy's plan-relevant configuration: its baskets with their tokens and weights,
 * how many tokens a batch buys, catch-up, the policy for money of a token it can't buy, stock rules and pricing policy, price protection,
 * liquidity floor, fee limits, DEX, wallet and destination. Name, schedule, share of deposits and on/off don't plan anything
 * and are left out, so renaming a strategy or switching it off changes nothing.
 *
 * What a batch left behind is only valid while that fingerprint holds:
 *  - money it kept in the pot for a token is free again once what it is owed changed (stillOwed), and the next batch
 *    splits it by the current basket (the planner reads it that way at once, even before anything is written);
 *  - a buy of it not signed yet is cancelled and its money goes back to the pot, free.
 * Anything signed, sent, or simulated before signing is left alone: it settles on chain first, and only what it gives back
 * returns to the pot. Nothing here creates money, credits a deposit again or deletes a row; each change is journaled.
 *
 * Batches from before this version carry no fingerprint: one is stale when the basket it bought is none of the strategy's
 * baskets any more (a weight change of the same basket can't be told for them).
 */

/** Not signed yet: cancelling gives the money back. */
const UNSIGNED: ExecutionStatus[] = ["pending", "quoted", "held"];
/** Signed, sent, or simulated before signing: it settles before its money is anyone's again. */
const IN_FLIGHT: ExecutionStatus[] = ["simulated", "signed", "submitted"];

export const SUPERSEDED = "superseded by a change of the strategy's configuration";

const basketIds = (s: StrategyRow) => (s.allocation.mode === "basket" ? [s.allocation.basketId] : [...s.allocation.basketIds]);

/** JSON with object keys sorted, so the same configuration always hashes the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

function basketsOf(store: Store, s: StrategyRow) {
  return basketIds(s).map((id) => {
    const b = store.getBasket(id);
    // Alternatives and a chain are listed only where an item has them, so a basket without keeps the fingerprint it always had.
    // The whole basket, whichever lane asks: an edit of any chain's items replans every lane.
    const row = (i: NonNullable<typeof b>["items"][number]) => {
      const out: unknown[] = [i.token, i.weightBps];
      if (i.alternatives?.length || i.chain) out.push(i.alternatives ?? []);
      if (i.chain) out.push(i.chain);
      return out;
    };
    return { id, items: b ? b.items.map(row) : null };
  });
}

/**
 * What the strategy owes its tokens: how its money is split (allocation, baskets with their weights and alternatives), where it is
 * (the wallet) and whether a token's share stays its own (unavailableFunds). Money kept for a token stays kept while this holds; a
 * change of how buys are made (fees, priority, slippage, venue, delivery, limits) changes configFingerprint only.
 */
export function allocationFingerprint(store: Store, s: StrategyRow): string {
  const relevant = {
    allocation: s.allocation,
    baskets: basketsOf(store, s),
    unavailableFunds: s.unavailableFunds,
    walletId: s.primary?.walletId ?? s.walletId,
  };
  return createHash("sha256").update(canonical(relevant)).digest("hex").slice(0, 16);
}

/** What a share waiting for its venue's smallest order depends on besides its token's weight. */
const holdTerms = (s: StrategyRow): string => `${s.primary?.walletId ?? s.walletId}:${s.unavailableFunds}`;

/** The weights the strategy's baskets give a token, each in its whole basket: a lane's plan has them scaled to its own chain. */
const basketWeights = (store: Store, s: StrategyRow, key: string): number[] =>
  basketIds(s).flatMap((id) => {
    const basket = store.getBasket(id);
    return basket?.items.filter((i) => tokenKey(itemChain(i, basket), i.token) === key).map((i) => i.weightBps) ?? [];
  });

/** What a batch writes down about the tokens whose money waits for their venue's smallest order (or waited, and is spent by it). */
export function venueHoldsOf(store: Store, s: StrategyRow, tokens: string[]): StoredPlan["venueHolds"] {
  if (tokens.length === 0) return undefined;
  const weights = tokens.map((t): [string, number[]] => [tokenKey(s.chain, t), basketWeights(store, s, tokenKey(s.chain, t))]);
  return { weights: Object.fromEntries(weights), terms: holdTerms(s) };
}

/**
 * Whether the batch kept the token's share for its venue's smallest order (ADR 0013) and the strategy's baskets still give the token
 * the same weight. Such a share is gathered over many deposits and with catch-up off nothing would restore it, so an edit of the other
 * weights leaves it alone.
 */
function venueHoldStands(store: Store, s: StrategyRow, chain: ChainKey, token: string, plan: StoredPlan): boolean {
  if (plan.venueHolds?.terms !== holdTerms(s)) return false;
  const key = tokenKey(chain, token);
  const planned = plan.venueHolds.weights?.[key];
  return planned !== undefined && planned.length > 0 && planned.join() === basketWeights(store, s, key).join();
}

/** A token as one set holds it: its chain and its address, since an address means a token only on its chain. */
const tokenKey = (chain: ChainKey, token: string) => `${chain}:${normalizeAsset(chain, token)}`;

/** The tokens the strategy's baskets list now on every chain, alternatives included, as tokenKey makes them. */
function basketTokens(store: Store, s: StrategyRow): Set<string> {
  const out = new Set<string>();
  for (const id of basketIds(s)) {
    const basket = store.getBasket(id);
    if (!basket) continue;
    for (const i of basket.items) {
      const chain = itemChain(i, basket);
      out.add(tokenKey(chain, i.token));
      for (const a of i.alternatives ?? []) out.add(tokenKey(chain, a));
    }
  }
  return out;
}

/**
 * Whether money kept for `token` by a batch (or by a buy of it) is still owed to that token: the token is still in the basket and the
 * batch was planned with the allocation the strategy has now, or (a share waiting for its venue's smallest order) at least with the token's own weight in it. A batch from before allocation fingerprints is judged by its token alone.
 */
function stillOwed(
  store: Store,
  s: StrategyRow,
  chain: ChainKey,
  batchId: string | null,
  token: string,
  allocation: string,
  tokens = basketTokens(store, s),
  config = () => configFingerprint(store, s),
): boolean {
  if (!tokens.has(tokenKey(chain, token))) return false;
  if (!batchId) return true;
  const b = store.getBatch(batchId);
  if (!b) return true;
  if (typeof b.plan.allocationFingerprint === "string") return b.plan.allocationFingerprint === allocation || venueHoldStands(store, s, chain, token, b.plan);
  // Planned before allocation fingerprints: an unchanged configuration is an unchanged allocation; a changed one can't tell which
  // part changed, so it is judged as before (freed). Batches from before any fingerprint keep money for a token still in the basket.
  if (typeof b.plan.configFingerprint === "string") return b.plan.configFingerprint === config();
  return true;
}

/** Whether a retired buy's money goes back free (its token is no longer owed it) or stays kept for its token. */
export function retiredMoneyIsFree(store: Store, s: StrategyRow, e: ExecutionRow, allocation = allocationFingerprint(store, s)): boolean {
  const token = typeof e.params.legToken === "string" ? e.params.legToken : e.assetOut;
  // The chain the buy was made on: a lane's buy is judged against its own chain's tokens.
  return !token || !stillOwed(store, s, e.chain, e.batchId, token, allocation);
}

export function configFingerprint(store: Store, s: StrategyRow): string {
  const baskets = basketsOf(store, s);
  const relevant = {
    allocation: s.allocation,
    baskets,
    maxAssetsPerBuy: s.maxAssetsPerBuy,
    // "instant" is what strategies did before the setting: left out, so their fingerprint (and the plans made with it) stays valid.
    executionMode: s.executionMode === "instant" ? undefined : s.executionMode,
    catchUpBps: s.catchUpBps,
    unavailableFunds: s.unavailableFunds,
    stockRules: s.stockRules,
    // Only a policy the stock rules don't already say (EXTENDED_HOURS, ADAPTIVE) adds to the fingerprint, so strategies saved before
    // policies keep theirs: a deploy replans nothing.
    pricingPolicy: s.pricingPolicy === pricingPolicyOf(s.stockRules) ? undefined : s.pricingPolicy,
    maxPriceImpactBps: s.maxPriceImpactBps,
    minLiquidityUsd: s.minLiquidityUsd,
    maxFeePct: s.maxFeePct,
    // Left out while individual (what every strategy was before), so existing plans stay valid.
    feePolicy: s.feePolicy === "individual" ? undefined : s.feePolicy,
    maxLegFeePct: s.maxLegFeePct ?? undefined,
    feeLevel: s.feeLevel,
    dex: s.primary?.dex ?? s.dex,
    slippageBps: s.slippageBps,
    minTradeUsd: s.minTradeUsd,
    maxTradeUsd: s.maxTradeUsd,
    // The strategy's own wallet and destination, whichever lane computes it: one configuration, one fingerprint.
    walletId: s.primary?.walletId ?? s.walletId,
    destination: s.primary?.destination ?? s.destination,
  };
  return createHash("sha256").update(canonical(relevant)).digest("hex").slice(0, 16);
}

/**
 * The configuration's version: 1 for the first fingerprint seen, one more each time it changes. Kept in settings
 * (planver:<id>); a change of name or schedule doesn't count.
 */
export function configVersion(store: Store, s: StrategyRow, opts: { peek?: boolean } = {}): { version: number; fingerprint: string; changedAt: string } {
  const fingerprint = configFingerprint(store, s);
  const key = `planver:${s.id}`;
  const cur = store.getKv<{ version: number; fingerprint: string; changedAt: string }>(key);
  if (cur?.fingerprint === fingerprint) return cur;
  const next = { version: (cur?.version ?? 0) + 1, fingerprint, changedAt: new Date().toISOString() };
  // A dry run or a read reports the version it would be, and writes nothing.
  if (!opts.peek) store.setKv(key, next);
  return next;
}

/** Whether a batch was planned with the strategy's current configuration (unknown batch: assumed current). */
export function batchIsCurrent(store: Store, s: StrategyRow, batchId: string | null, fingerprint = configFingerprint(store, s)): boolean {
  if (!batchId) return true;
  const b = store.getBatch(batchId);
  if (!b) return true;
  if (typeof b.plan.configFingerprint === "string") return b.plan.configFingerprint === fingerprint;
  return b.basketId === null || basketIds(s).includes(b.basketId);
}

/** The batch a reservation comes from: the one that kept the money, or the one whose buy gave it back. */
function originBatch(store: Store, c: CreditRow): string | null {
  if (c.sourceBatchId) return c.sourceBatchId;
  if (c.sourceExecutionId) return store.getExecution(c.sourceExecutionId)?.batchId ?? null;
  return null;
}

/**
 * Reserved credits no longer owed to their token: the token left the basket, or the allocation they were kept under changed (for a venue's smallest order: its own weight). The planner
 * spends them as free money. A change of how buys are made (fee level, limits, slippage, delivery) keeps them: the money was owed to the
 * token and still is.
 */
export function staleReservations(store: Store, s: StrategyRow, credits: CreditRow[], allocation = allocationFingerprint(store, s)): CreditRow[] {
  const tokens = basketTokens(store, s);
  const config = configFingerprint(store, s);
  // Each credit on its own wallet's chain: a strategy with lanes keeps money for tokens on several chains.
  const chainOf = (c: CreditRow) => store.getWallet(c.walletId)?.chain ?? s.chain;
  return credits.filter(
    (c) => c.reservedFor !== null && !stillOwed(store, s, chainOf(c), originBatch(store, c), c.reservedFor, allocation, tokens, () => config),
  );
}

/** An unsigned pot buy planned with an earlier configuration. */
export function isStaleBuy(store: Store, s: StrategyRow, e: ExecutionRow, fingerprint = configFingerprint(store, s)): boolean {
  return isPotFunded(e) && e.parentId === null && !batchIsCurrent(store, s, e.batchId, fingerprint);
}

function legs(store: Store, strategyId: string, statuses: ExecutionStatus[]): ExecutionRow[] {
  return store.executionsByStatus(statuses).filter((e) => e.strategyId === strategyId && (e.kind === "auto_buy" || e.kind === "gas_topup"));
}

export interface ReplanReport {
  strategyId: string;
  dryRun: boolean;
  configurationVersion: number;
  configFingerprint: string;
  /** Unsigned buys of earlier plans: cancelled, their money back in the pot, free. */
  staleBuys: { executionId: string; token: string | null; asset: string; amount: string; status: string }[];
  /** Money kept for a token by an earlier plan: free again. */
  staleReservations: { creditId: string; token: string; asset: string; amount: string }[];
  /** Signed or sent buys: they settle first; nothing of theirs is released. */
  inFlight: { executionId: string; token: string | null; asset: string; amount: string; status: string; txHash: string | null }[];
  /** Whether the retry-storm pause of this strategy was lifted (it was about the old plan). */
  cooldownCleared: boolean;
}

/**
 * Finds what earlier plans left (unsigned buys, reservations) and, unless dryRun, retires it in one transaction: buys cancelled
 * with their money back as free money, reservations released, the strategy's retry-storm pause lifted, the change journaled.
 * Idempotent: a second call finds nothing. Never touches signed or sent buys, global holds of a token (asset_status), the
 * emergency stop or limits; never starts a buy.
 */
export function replanStrategy(store: Store, s: StrategyRow, opts: { dryRun: boolean }): ReplanReport {
  const run = () => {
    const { version, fingerprint } = configVersion(store, s, { peek: opts.dryRun });
    const buys = legs(store, s.id, UNSIGNED).filter((e) => isStaleBuy(store, s, e, fingerprint));
    const reserved = staleReservations(store, s, store.openCredits(s.id));
    const flying = legs(store, s.id, IN_FLIGHT);
    const report: ReplanReport = {
      strategyId: s.id,
      dryRun: opts.dryRun,
      configurationVersion: version,
      configFingerprint: fingerprint,
      staleBuys: buys.map((e) => ({ executionId: e.id, token: e.assetOut, asset: e.assetIn, amount: e.amountIn, status: e.status })),
      staleReservations: reserved.map((c) => ({ creditId: c.id, token: c.reservedFor!, asset: c.asset, amount: c.amount })),
      inFlight: flying.map((e) => ({ executionId: e.id, token: e.assetOut, asset: e.assetIn, amount: e.amountIn, status: e.status, txHash: e.txHash })),
      cooldownCleared: false,
    };
    if (opts.dryRun || (buys.length === 0 && reserved.length === 0)) return report;

    const cancelled: string[] = [];
    for (const e of buys) {
      // Conditional on the status read: a step the executor took meanwhile wins, and then nothing is returned.
      const moved = store.transitionExecution(e.id, UNSIGNED, { status: "cancelled", error: `Cancelled: ${SUPERSEDED}`, nextAttemptAt: 0 });
      if (!moved) continue;
      // Retired, not refused: its money stays kept for its token unless the token is no longer owed it.
      settleUnspent(store, moved, SUPERSEDED, { free: retiredMoneyIsFree(store, s, moved) });
      cancelled.push(e.id);
    }
    store.releaseReservations(reserved.map((c) => ({ id: c.id, reservedFor: c.reservedFor! })));
    // A retry storm is per lane on a strategy with lanes: all of them were about the plan that was retired.
    for (const key of [cooldownKey(s.id), ...store.lanesOf(s).map((l) => cooldownKey(s.id, l.chain))]) {
      const cooldown = store.getKv<{ until: number; reason: string }>(key);
      if (cooldown && /retry storm/.test(cooldown.reason)) {
        store.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
        report.cooldownCleared = true;
      }
    }
    report.staleBuys = report.staleBuys.filter((b) => cancelled.includes(b.executionId));
    // The journal: enough to see, and undo by hand, what was retired (reserved_for of each credit, the buys cancelled).
    store.setKv(`replan:${s.id}:${new Date().toISOString()}`, {
      version,
      fingerprint,
      cancelled,
      released: reserved.map((c) => ({ creditId: c.id, reservedFor: c.reservedFor, amount: c.amount, asset: c.asset })),
      cooldownCleared: report.cooldownCleared,
    });
    return report;
  };
  return opts.dryRun ? run() : store.transaction(run);
}
