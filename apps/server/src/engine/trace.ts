import {
  batchFees,
  batchHealth,
  batchProgress,
  batchTiming,
  CHAINS,
  legDelivery,
  NATIVE,
  normalizeAsset,
  redactSecrets,
  toFloat,
  type ActivityTrace,
  type BatchSummary,
  type BatchProgress,
  type ChainKey,
  type Deposit,
  type ProgressLeg,
  StepTiming,
  type TraceLeg,
  type TraceSource,
  TERMINAL_STATUSES,
} from "@diversify/shared";
import { HELD_NOTE, TOO_OLD_NOTE } from "./lane-holds.ts";
import {
  publicExecution,
  type BatchCreditRow,
  type BatchRow,
  type DepositRow,
  type ExecutionRow,
  type Store,
  type StrategyRow,
  type WalletRow,
} from "../db/store.ts";
import { addressBook } from "./address-book.ts";
import { mayBeSent } from "./executor.ts";
import { LIQUIDITY_PACE_MS, sliceWaitsUntil } from "./liquidity-pace.ts";
import type { PriceService } from "./prices.ts";

/**
 * The path of money through one batch, read from what the engine stored: the credits that funded it,
 * the buys it planned, and the transfers that followed each confirmed buy. Nothing here is written back.
 */

interface Loaded {
  batch: BatchRow;
  strategy: StrategyRow | null;
  wallet: WalletRow | null;
  chain: ChainKey;
  credits: BatchCreditRow[];
  executions: ExecutionRow[];
  /** The forward transfer that followed each buy, by the buy's id. */
  forwardOf: Map<string, ExecutionRow>;
}

function load(store: Store, batchId: string): Loaded | null {
  const batch = store.getBatch(batchId);
  if (!batch) return null;
  const strategy = store.strategyRecord(batch.strategyId);
  const executions = store.batchExecutions(batchId);
  const forwardOf = new Map<string, ExecutionRow>();
  for (const child of store.childExecutions(executions.map((e) => e.id))) if (child.parentId && child.kind === "forward") forwardOf.set(child.parentId, child);
  // A batch of a lane other than the strategy's own was made on that lane's chain and wallet.
  const chain = batch.plan.lane ?? strategy?.chain ?? executions[0]?.chain;
  if (!chain) return null;
  const walletId = strategy ? (store.lanesOf(strategy).find((l) => l.chain === chain)?.walletId ?? strategy.walletId) : null;
  return { batch, strategy, wallet: walletId ? store.walletRecord(walletId) : null, chain, credits: store.batchCredits(batchId), executions, forwardOf };
}

/** The batch an id belongs to: a batch id, a buy of the batch, or the transfer that followed one. */
export function batchIdFor(store: Store, id: string): string | null {
  if (store.getBatch(id)) return id;
  const e = store.getExecution(id);
  if (!e) return null;
  return e.batchId ?? store.buyBehind(e)?.batchId ?? null;
}

export function toDepositView(store: Store, d: DepositRow): Deposit {
  const meta = d.asset === NATIVE ? { symbol: CHAINS[d.chain].nativeSymbol, decimals: CHAINS[d.chain].nativeDecimals } : store.getToken(d.chain, d.asset);
  // `lane:<id>` is what a transfer's payout is noted with, `lane:held` money that may be one (engine/lane-holds.ts).
  const lane = d.note?.startsWith("lane:") ? { moveId: d.note === HELD_NOTE ? null : d.note.slice(5) } : undefined;
  // The engine treats the simulator chain's money as real there (it signs and settles); whoever reads it is told that it is not.
  const simulated = d.simulated || d.chain === "mock";
  return {
    ...d,
    simulated,
    symbol: meta?.symbol ?? null,
    decimals: meta?.decimals ?? null,
    ...(lane && { lane }),
    ...(d.note === TOO_OLD_NOTE && { tooOld: true }),
  };
}

/** Name of a destination: the address-book label, or the label of one of the server's own wallets. */
function destinationLabel(store: Store, chain: ChainKey, address: string): string | null {
  const a = normalizeAsset(chain, address);
  return (
    addressBook(store).find((e) => e.chain === chain && e.address === a)?.label ??
    store.walletRecords().find((w) => w.chain === chain && normalizeAsset(chain, w.address) === a)?.label ??
    null
  );
}

function deliveryOf(store: Store, l: Loaded, leg: ExecutionRow) {
  const forward = l.forwardOf.get(leg.id) ?? null;
  return legDelivery(publicExecution(leg), forward ? publicExecution(forward) : null, {
    destination: leg.toAddress ? destinationLabel(store, l.chain, leg.toAddress) : null,
    walletLabel: l.wallet?.label ?? null,
    walletAddress: l.wallet?.address ?? null,
    walletIsVault: l.wallet?.keySource === "contract",
  });
}

function decimalsOf(store: Store, chain: ChainKey, asset: string): number | null {
  return asset === NATIVE ? CHAINS[chain].nativeDecimals : (store.getToken(chain, asset)?.decimals ?? null);
}

/** USD per unit of what a buy received. Needs the buy's USD value and the token's decimals. */
function priceOf(store: Store, e: ExecutionRow): number | null {
  const out = e.actualOut ?? e.expectedOut;
  const decimals = e.assetOut ? decimalsOf(store, e.chain, e.assetOut) : null;
  if (!out || decimals === null || e.usdValue === null) return null;
  const units = toFloat(out, decimals);
  return units > 0 ? e.usdValue / units : null;
}

/** What each credit was worth in USD: the deposit's stored value pro rata, else the returned buy's, else today's price. */
async function sourceUsd(
  prices: Pick<PriceService, "valueUsd">,
  chain: ChainKey,
  c: BatchCreditRow,
  deposit: DepositRow | null,
  returnedFrom: ExecutionRow | null,
): Promise<number | null> {
  const amount = BigInt(c.amount);
  if (deposit?.usdValue != null && BigInt(deposit.amount) > 0n) return (deposit.usdValue * Number((amount * 10_000n) / BigInt(deposit.amount))) / 10_000;
  if (returnedFrom?.usdValue != null && BigInt(returnedFrom.amountIn) === amount) return returnedFrom.usdValue;
  return prices.valueUsd(chain, c.asset, amount).catch(() => null);
}

/** The execution a credit came back from: a buy that gave money back, or a conversion whose output it is (engine/conversion.ts). */
const backFrom = (c: BatchCreditRow): string | null => c.sourceExecutionId ?? c.convertedFrom ?? null;

function sourceKind(c: BatchCreditRow): TraceSource["kind"] {
  return c.depositId ? "deposit" : backFrom(c) ? "returned" : "wallet";
}

/** The full story of a batch, or null when it does not exist. */
export async function buildTrace(store: Store, prices: Pick<PriceService, "valueUsd">, batchId: string): Promise<ActivityTrace | null> {
  const l = load(store, batchId);
  if (!l) return null;
  const { batch, strategy, wallet } = l;

  const sources: TraceSource[] = [];
  for (const c of l.credits) {
    const deposit = c.depositId ? store.getDeposit(c.depositId) : null;
    const from = backFrom(c);
    const returnedFrom = from ? store.getExecution(from) : null;
    sources.push({
      ...(c.transferredFrom && { moveId: c.transferredFrom }),
      id: c.id,
      kind: sourceKind(c),
      at: c.createdAt,
      asset: c.asset,
      amount: c.amount,
      usdValue: await sourceUsd(prices, l.chain, c, deposit, returnedFrom),
      deposit: deposit ? toDepositView(store, deposit) : null,
      returnedFrom: from,
      reason: from ? (c.note ?? "").replace(/^Returned:\s*/, "") || null : null,
    });
  }

  const legs: TraceLeg[] = l.executions.map((e) => ({ execution: publicExecution(e), priceUsd: priceOf(store, e), delivery: deliveryOf(store, l, e) }));
  const basket = batch.basketId ? store.basketRecord(batch.basketId) : null;
  return {
    batch: {
      id: batch.id,
      createdAt: batch.createdAt,
      chain: l.chain,
      strategyId: batch.strategyId,
      strategyName: strategy?.name ?? null,
      walletId: wallet?.id ?? null,
      walletLabel: wallet?.label ?? null,
      walletAddress: wallet?.address ?? null,
      basketId: batch.basketId,
      basketName: basket?.name ?? null,
      simulated: batch.plan.simulated ?? false,
      totalUsd: batch.totalUsd,
      plan: {
        legs: (batch.plan.legs ?? []).map((p) => ({ asset: p.token, shareBps: p.shareBps, targetWeightBps: p.targetWeightBps })),
        gasTopUp: batch.plan.gasTopUp ?? null,
        cashKeptUsd: batch.plan.cashKeptUsd ?? 0,
        feeEstimateUsd: batch.plan.feeEstimateUsd ?? null,
      },
    },
    sources,
    legs,
    health: batchHealth([...l.executions, ...l.forwardOf.values()]),
    timing: timingOf(store, batch.id, batch.createdAt),
    fees: batchFees(l.executions, [...l.forwardOf.values()]),
  };
}

/** The medians of what the executor measured for this batch's buys and transfers; an entry that does not parse is left out. */
function timingOf(store: Store, batchId: string, since: string) {
  const entries = store.timingEvents(batchId, since).flatMap((d) => {
    const timing = StepTiming.safeParse(d.timing);
    return typeof d.kind === "string" && timing.success ? [{ kind: d.kind, timing: timing.data }] : [];
  });
  return batchTiming(entries);
}

const progressLeg = (e: ExecutionRow): ProgressLeg => ({
  ...publicExecution(e),
  retryAt: e.nextAttemptAt > 0 ? new Date(e.nextAttemptAt).toISOString() : null,
  notBefore: e.notBefore,
});

/**
 * A thin token of this batch cut to its depth whose rest still waits for the next slice (liquidity-pace.ts). The pause belongs to
 * this batch only when its buy set it: marked between the batch's start and the buy's last update, and money came back from it.
 */
function pendingSlice(store: Store, l: Loaded, now: number): { token: string; until: string } | null {
  for (const e of l.executions) {
    // A pause set by this buy ends at most LIQUIDITY_PACE_MS after its last update: older buys need no lookup.
    if (e.kind !== "auto_buy" || e.status !== "confirmed" || !e.assetOut || Date.parse(e.updatedAt) + LIQUIDITY_PACE_MS <= now) continue;
    const token = typeof e.params.legToken === "string" ? e.params.legToken : e.assetOut;
    const until = sliceWaitsUntil(store, l.batch.strategyId, e.chain, token, now);
    if (until === null) continue;
    const markedAt = until - LIQUIDITY_PACE_MS;
    if (markedAt >= Date.parse(l.batch.createdAt) && markedAt <= Date.parse(e.updatedAt) && store.hasReturnedCredit(e.id))
      return { token, until: new Date(until).toISOString() };
  }
  return null;
}

/** What every batch of one feed page shares, read once per request. */
export interface SummaryContext {
  killSwitch: boolean;
  /** Per wallet, the executions whose transaction may be on the chain: the executor starts nothing else on that wallet meanwhile. */
  inFlight: ReadonlyMap<string, ReadonlySet<string>>;
}

export function summaryContext(store: Store): SummaryContext {
  const inFlight = new Map<string, Set<string>>();
  for (const e of store.executionsByStatus(["signed", "submitted"]))
    if (mayBeSent(e)) inFlight.set(e.walletId, (inFlight.get(e.walletId) ?? new Set()).add(e.id));
  return { killSwitch: store.getSettings().killSwitch, inFlight };
}

function progressOf(l: Loaded, ctx: SummaryContext, store: Store, now = new Date()): BatchProgress {
  const all = [...l.executions, ...l.forwardOf.values()];
  const open = all.some((e) => !TERMINAL_STATUSES.includes(e.status));
  const own = new Set(all.map((e) => e.id));
  // Not seen here: a bridge or lane transfer claiming the wallet (the executor's walletsHeldByOthers, kept in memory).
  const walletBusy = [...new Set(all.map((e) => e.walletId))].some((w) => [...(ctx.inFlight.get(w) ?? [])].some((id) => !own.has(id)));
  return batchProgress(
    {
      createdAt: l.batch.createdAt,
      legs: l.executions.map(progressLeg),
      forwards: [...l.forwardOf.values()].map(progressLeg),
      killSwitch: ctx.killSwitch,
      walletBusy,
      slice: open ? null : pendingSlice(store, l, now.getTime()),
    },
    now,
  );
}

/** The one-line version of a batch for the timeline. Reads only stored data: no prices, no network. */
export function summarizeBatch(store: Store, batchId: string, ctx: SummaryContext = summaryContext(store)): BatchSummary | null {
  const l = load(store, batchId);
  if (!l) return null;
  const buys = l.executions.filter((e) => e.kind === "auto_buy");

  const grouped = new Map<string, { kind: TraceSource["kind"]; asset: string; amount: bigint; count: number }>();
  for (const c of l.credits) {
    const kind = sourceKind(c);
    const g = grouped.get(`${kind}:${c.asset}`) ?? { kind, asset: c.asset, amount: 0n, count: 0 };
    g.amount += BigInt(c.amount);
    g.count++;
    grouped.set(`${kind}:${c.asset}`, g);
  }

  const delivery = {
    mode: "none" as "direct" | "forward" | "hold" | "none",
    address: null as string | null,
    label: null as string | null,
    direct: 0,
    delivered: 0,
    inTransit: 0,
    waiting: 0,
    failed: 0,
    cancelled: 0,
    kept: 0,
  };
  for (const leg of buys) {
    const d = deliveryOf(store, l, leg);
    if (delivery.mode === "none" && d.mode !== "none") Object.assign(delivery, { mode: d.mode, address: d.address, label: d.label });
    if (d.state === "delivered" && d.mode === "direct") delivery.direct++;
    if (d.state === "delivered") delivery.delivered++;
    else if (d.state === "in_transit") delivery.inTransit++;
    else if (d.state === "waiting") delivery.waiting++;
    else if (d.state === "failed") delivery.failed++;
    else if (d.state === "cancelled") delivery.cancelled++;
    else if (d.state === "kept") delivery.kept++;
  }

  const all = [...l.executions, ...l.forwardOf.values()];
  return {
    id: l.batch.id,
    createdAt: l.batch.createdAt,
    chain: l.chain,
    strategyId: l.batch.strategyId,
    strategyName: l.strategy?.name ?? null,
    simulated: l.batch.plan.simulated ?? false,
    totalUsd: l.batch.totalUsd,
    health: batchHealth(all),
    sources: [...grouped.values()].map((g) => ({ ...g, amount: g.amount.toString() })),
    tokens: [...new Set(buys.map((e) => e.assetOut).filter((a): a is string => a !== null))],
    buys: { total: buys.length, confirmed: buys.filter((e) => e.status === "confirmed").length },
    gasTopUp: l.executions.some((e) => e.kind === "gas_topup"),
    delivery,
    error: (() => {
      const text =
        all.find((e) => e.status === "failed" && e.error)?.error ?? all.find((e) => (e.status === "skipped" || e.status === "cancelled") && e.error)?.error;
      // Stored as the engine wrote it: redacted on the way out, as a buy's own error is.
      return text ? redactSecrets(text) : null;
    })(),
    progress: progressOf(l, ctx, store),
  };
}
