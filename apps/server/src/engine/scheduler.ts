import { randomUUID } from "node:crypto";
import {
  CASH,
  CHAINS,
  formatUnits,
  laneCoinAddress,
  NATIVE,
  normalizeAsset,
  type BasketItem,
  type ChainKey,
  type StrategyState,
  upcomingRuns,
  waitRecord,
  type WaitCode,
  type WaitRecord,
} from "@diversify/shared";
import { errorMessage, type ChainRegistry } from "../chains/registry.ts";
import type { FeeLevel } from "../chains/types.ts";
import type { CreditRow, DepositRow, Store, StrategyRow, SwapRoute, WalletRow } from "../db/store.ts";
import { publicExecution } from "../db/store.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { type AssetHealth, RETRY_BY_HAND } from "./asset-health.ts";
import { strategyTokens } from "./strategy-tokens.ts";
import { activeBasket, foldAlternatives, holdingsInScope, keepToBudget, owedAfter, splitAmount, splitBatch, type Leg, type SplitInput } from "./allocator.ts";
import { setAsideDust } from "./dust.ts";
import { gathers, holdsSmallLegs, legFeePct, planFeePct, pooledFees, worthFeePct } from "./execution-mode.ts";
import type { EventBus } from "../db/events.ts";
import { Loop, loopFailed, type Pulse, Steps } from "./loop.ts";
import { relayStable } from "../chains/relay/contracts.ts";
import { isRelayChain } from "./bridge-relay.ts";
import type { PotNeed, WaitNote } from "./lane-waits.ts";
import {
  buyFee,
  feeFloor,
  feeOnRoute,
  legFloor,
  legNeeds,
  legsFeeUsd,
  legsWithin,
  minBuyUsd,
  partsFeeUsd,
  plannedFeeRatio,
  usdText,
  type AssetFee,
  type FeeLimit,
  type PlannedRoute,
} from "./fees.ts";
import { sliceWaiting } from "./liquidity-pace.ts";
import { plannedTransfers, sameAddress } from "./delivery.ts";
import { isUsMarketOpen, stockLegWaits, utcMinute } from "./market-hours.ts";
import { stockWindow } from "./pricing-policy.ts";
import { stockWaits } from "./stock-waits.ts";
import { clearNoGas, warnNoGas } from "./gas-warning.ts";
import { assertKeyStrategy } from "./key-bounds.ts";
import { assertKeyBuyLimit, countedShare, type KeyBuy, type KeyBuyer, noBuyPrice } from "./key-buys.ts";
import {
  basketsTouch,
  cooldownKey,
  cooldownKeysOf,
  isRemoteLane,
  laneBasket,
  laneKey,
  laneView,
  laneViews,
  minBatchOf,
  nextRunOf,
  refreshLane,
} from "./lanes.ts";
import { readOwed, writeOwed } from "./owed.ts";
import { boughtCoinHeld, coinOwed } from "./coin-owed.ts";
import { type CoinBudget, coinInFlight, feeReserve, legsCoinPaysFor } from "./fee-coin.ts";
import { gasWaitReason, recordBaseFees } from "./gas-history.ts";
import { gasHold, newMoneySince } from "./gas-wait.ts";
import { finishClosing } from "./lifecycle.ts";
import { buyableAs, wrongTokens } from "./representations.ts";
import { allocationFingerprint, configFingerprint, staleReservations, venueHoldsOf } from "./replan.ts";
import { isStable, STABLECOINS } from "../chains/coins.ts";
import type { PriceService } from "./prices.ts";
import { venueMinimum } from "./venue-minimum.ts";

interface PotGroup {
  simulated: boolean;
  credits: CreditRow[];
  byAsset: Map<string, bigint>;
  /** USD of each asset; null when one of them has no price. */
  usdByAsset: Map<string, number> | null;
  usd: number | null;
}

/** How much of a buy a token's money makes up so far, USD. */
export interface SliceWait {
  haveUsd: number;
  needUsd: number;
}

export interface BatchPlan {
  basketId: string;
  /** The basket's items as this plan read them: if the basket is edited while the plan waits on prices and fees, the plan is dropped. */
  basketItems: string;
  /** configFingerprint when planning began, every basket of a rotation included: money kept for a token follows them all. */
  configuration: string;
  totalUsd: number | null;
  feeEstimateUsd: number | null;
  /** The smallest leg the fee limit and the minimum trade allow, USD; null when it can't be told (no prices) or there is none. */
  minLegUsd: number | null;
  legs: Leg[];
  /** What the batch spends: the pot, less the assets too small to pay for a buy of their own, which stay in it. */
  pot: Map<string, bigint>;
  /** The credits behind `pot`, consumed by the batch. */
  credits: CreditRow[];
  /** USD of each asset of `pot`; null without prices. */
  potUsd: Map<string, number> | null;
  /**
   * What the batch does to what each token is owed (catch-up off, real money only): the split it was planned with, applied
   * when it is committed; "clear" when a catch-up speed (holdings) remembers instead; null leaves it alone.
   */
  owed: SplitInput | "clear" | null;
  /** `coinOut`: what the refill was sized to bring, native base units. */
  gasTopUp: { asset: string; amount: bigint; coinOut: bigint } | null;
  /** USD of stablecoin inputs that the "keep in stablecoins" share leaves untouched. */
  cashKeptUsd: number;
  /** Stock legs planned while the US market is closed: their buys may not start before the session opens (`at`). */
  waitForOpen: { at: Date; tokens: Set<string> } | null;
  /** Basket tokens set aside (no route, no reference price, …): no leg this time, their weight kept. */
  setAside: string[];
  /** Rent the batch's buys lock in new token accounts, native base units (a refundable deposit, not a fee). */
  rentNative: bigint;
  /** Tokens left out of this batch because the wallet's coin can't pay for their accounts yet. */
  rentWaits: string[];
  /**
   * Legs that get no buy now (set aside, or no coin for their account) while the policy keeps their money: their share stays in
   * the pot, reserved for the token (unavailableFunds "keep").
   */
  held: string[];
  /** Money already reserved for a token (an earlier batch kept it) that this batch spends on that token's buy. */
  reserved: Map<string, CreditRow[]>;
  /**
   * Legs held because their share is below the smallest buy worth its fee (also in `held`): nothing is bought for them now, their
   * money stays in the pot, kept for the token, until what is kept is worth a buy.
   */
  small?: string[];
  /**
   * The legs of `small` that wait for the smallest order of the one venue that fills their token (engine/venue-minimum.ts): what is
   * there for the token, this batch's share included, and what a buy needs, USD.
   */
  minimums?: Map<string, SliceWait>;
  /**
   * The parts (sliceKey) under that smallest order. Every coin the batch spends is a swap of its own, so a leg can be bought with one
   * coin while its small part in another stays kept for the token; a leg all of whose parts are here is in `small`.
   */
  short?: ReadonlySet<string>;
  /** Logical baskets: basket item → the alternative bought in its place while the item's own token is set aside. */
  substitutes?: Map<string, string>;
  /**
   * A shared fee budget (feePolicy portfolio or hybrid): what the buys made now may pay in network fees together, USD, after the gas
   * refill's. Each buy gets an equal share, capped at the per-buy limit, and the executor holds it to that share.
   */
  feeBudgetUsd?: number;
}

type PlanDraft = Omit<BatchPlan, "configuration">;

/** What a buy of one token has to be worth right now, from the network fee (see AssetMinimum in @diversify/shared). */
export interface TokenMinimums {
  technicalUsd: number | null;
  economicUsd: number | null;
  /** USD kept in the pot for each basket item. */
  reservedUsd: Map<string, number>;
  /** Why the minimums are not known, when they are not. */
  note: string | null;
  /** Tokens whose buy has to reach the smallest order of their venue first (engine/venue-minimum.ts), USD. */
  venueUsd?: Map<string, number>;
  /** The network fee of one buy, USD (the cheapest asset of the pot's); absent when unknown. */
  legFeeUsd?: number;
}

/** Why a pot is spent: on its schedule (false), or now because the owner or an API key asked for it. */
export type RunForce = false | "owner" | "agent";

/** A batch planned and not yet committed. */
interface PlannedBatch {
  s: StrategyRow;
  group: PotGroup;
  plan: BatchPlan;
}

/**
 * Retry storm: this many buys planned within the window and none confirmed means the strategy keeps planning money that can't be
 * spent (every token refused, an outage the per-token checks don't cover). It is paused for STORM_PAUSE_MS, and again for as long as
 * the window still shows the storm; the money stays in the pot. A confirmed buy ends it.
 */
export const STORM_WINDOW_MS = 60 * 60_000;
export const STORM_MIN_BUYS = 30;
export const STORM_PAUSE_MS = 60 * 60_000;

/** How long a lane waits before it looks again whether its wallet has coin for fees. */
const NO_GAS_PAUSE_MS = 10 * 60_000;
/** A refill takes at most this share of a batch (15%), so small deposits still mostly buy the basket. */
const GAS_MAX_SHARE_BPS = 1_500n;

interface GasRefill {
  asset: string;
  amount: bigint;
  usd: number;
  /** What the refill brings to the wallet, native base units (what it was sized for). */
  nativeOut: bigint;
  /** Network fee of the refill's own swap (and approval), USD. */
  feeUsd: number;
}

/** A refill's parameters. `coinOut` is read by the plans of other batches on its wallet while it is on its way (coinInFlight). */
const refillParams = (s: StrategyRow, refill: NonNullable<BatchPlan["gasTopUp"]>, keyBuy: ((asset: string, amount: bigint) => KeyBuy) | null) => ({
  feeLevel: s.feeLevel,
  slippageBps: Math.max(s.slippageBps, 100),
  coinOut: refill.coinOut.toString(),
  ...(keyBuy ? { apiBuy: keyBuy(refill.asset, refill.amount) } : {}),
});

/** A batch's legs with those held for their venue's smallest order (planFree). */
interface VenueHeld {
  legs: Leg[];
  minimums: Map<string, SliceWait>;
  short: Set<string>;
}
/** A batch fitted to its wallet's coin (Scheduler.fitCoin). */
interface CoinFit extends VenueHeld {
  input: SplitInput;
  spentNow: AssetFee[];
  gasTopUp: BatchPlan["gasTopUp"];
  refillFeeUsd: number;
  /** What the refill brings, native base units. */
  refillNative: bigint;
}

/** How long money that waits is still looked at as if a buy waited for it: a price or a balance that could not be read passes. */
const URGENT_LOOK_MS = 2 * 60_000;
/**
 * Spends strategy pots. Every few seconds, for each enabled strategy with open credits: is it due
 * (schedule, minimum batch), which basket is active, how should the money split (weights or drift),
 * and which legs are worth their network fee? Then, in one DB transaction, the credits are consumed
 * and the buy executions created — a credit can only ever be consumed once.
 */

const potWaitKey = (lane: string): string => `pot-wait:${lane}`;
/** The reasons of many tokens as part of one sentence: the first three, the rest counted (a wide basket sets dozens aside at once). */
const firstReasons = (texts: string[]): string[] => (texts.length > 3 ? [...texts.slice(0, 3), `and ${texts.length - 3} more`] : texts);

export class BatchScheduler {
  private store: Store;
  private chains: ChainRegistry;
  private bus: EventBus;
  private prices: PriceService;
  private catalog: TokenCatalog;
  private health: AssetHealth | null;
  private cantSign: (chain: ChainKey) => boolean;
  private waiting = new Map<string, string | null>();
  /** The code and figures of the last reason named per lane (because); used only while the lane waits for exactly that reason. */
  private coded = new Map<string, WaitNote>();
  /** The views only asked about (shortOnArrival) and the reason named for each: never mixed with why a lane really waits. */
  private asked = new WeakMap<StrategyRow, WaitNote | null>();
  /** The lanes whose plan in the making bought fewer tokens for counting only buys worth making (planWorth). */
  private fewer = new WeakSet<StrategyRow>();
  /** The pot (its credits) each lane's looks find, and since when it has been the same: see runLane. */
  private looked = new Map<string, { money: string; since: number }>();
  private loop: Loop | null = null;
  private running = false;
  private readonly steps = new Steps();
  /** Asked for while a round was running: its strategies may have been passed already, so another round follows. */
  private again = false;
  private onPlanned: () => void;

  constructor(deps: {
    store: Store;
    chains: ChainRegistry;
    bus: EventBus;
    prices: PriceService;
    catalog: TokenCatalog;
    health?: AssetHealth;
    /** Whether buys on this chain would have to be signed now and the vault is locked (see app.ts). */
    cantSign?: (chain: ChainKey) => boolean;
    /** A batch with buys was stored: they can start now. */
    onPlanned?: () => void;
  }) {
    this.onPlanned = deps.onPlanned ?? (() => undefined);
    this.health = deps.health ?? null;
    this.cantSign = deps.cantSign ?? (() => false);
    this.store = deps.store;
    this.chains = deps.chains;
    this.bus = deps.bus;
    this.prices = deps.prices;
    this.catalog = deps.catalog;
  }

  start(intervalMs = 5000): void {
    this.loop = new Loop({ every: intervalMs, run: () => this.tick(), onError: loopFailed(this.bus, "scheduler") });
    this.loop.start();
  }
  stop(): void {
    this.loop?.stop();
  }

  /** Its last finished round and its oldest open step, epoch ms. */
  pulse(): Pulse {
    return { lastTickAt: this.loop?.endedAt || null, openSince: this.steps.oldest() };
  }

  /** A pot got money: it is looked at now instead of at the next tick. */
  wake(): void {
    if (this.running) this.again = true;
    else this.loop?.wake();
  }

  /** Waits (up to timeoutMs) for a batch being planned; the credits and executions of a batch are committed in one transaction. */
  async drain(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.running && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  async tick(): Promise<void> {
    if (this.running) return;
    // Closed strategies whose buys have settled are archived (book-keeping only: nothing is signed, so not under the kill switch).
    for (const name of finishClosing(this.store)) this.bus.log("info", "strategies", `Strategy '${name}' archived: its last buys settled`);
    recordBaseFees(this.store, this.chains);
    if (this.store.getSettings().killSwitch) return;
    this.running = true;
    try {
      for (const s of this.store.listStrategies()) {
        // A strategy that is off waits for nothing: an old reason would outlive every change made to it meanwhile.
        if (!s.enabled) {
          this.forget(s.id);
          continue;
        }
        await this.steps.take(s.id, () =>
          this.run(s, false).catch((err) => {
            // A strategy with lanes has recorded the failure on the lane it happened on (run); one on a single chain records it here.
            if (this.store.lanesOf(s).length > 0) return;
            this.waiting.set(s.id, errorMessage(err));
            this.bus.logThrottled(`sched:${s.id}`, 120_000, "warn", "scheduler", `${s.name}: ${errorMessage(err)}`, { strategyId: s.id });
          }),
        );
      }
    } finally {
      this.running = false;
      if (this.again) this.loop?.wake();
      this.again = false;
    }
  }

  /**
   * Spends the pot of one strategy if due, or now when forced. Returns created execution ids. Who forced it matters: a run the
   * owner forces also buys stock legs outside the US session; one an API key forces keeps them waiting for the open, so an
   * agent can't move a stock buy out of the session the owner chose.
   */
  async run(s: StrategyRow, force: RunForce, key: KeyBuyer | null = null): Promise<string[]> {
    if (!key) return this.runLanes(s, force, null);
    // A key's run is held to the limit as a whole: every lane is planned first, then all of it is queued, or nothing.
    const planned: PlannedBatch[] = [];
    await this.runLanes(s, force, planned);
    return this.commitForKey(s.id, planned, force === "owner", key);
  }

  /** With `planned`, the batches are collected there instead of committed. */
  private async runLanes(s: StrategyRow, force: RunForce, planned: PlannedBatch[] | null): Promise<string[]> {
    // A strategy with lanes runs once per lane, each on its own view (engine/lanes.ts); one on a single chain runs as it always did.
    const views = s.lane ? [] : laneViews(this.store, s);
    if (views.length === 0) return this.runLane(s, force, planned);
    // One lane failing doesn't hold back the others; the first failure is reported once every lane has had its turn.
    const created: string[] = [];
    let failure: unknown = null;
    for (const view of views) {
      try {
        created.push(...(await this.runLane(view, force, planned)));
      } catch (err) {
        // The lane says why it waits (the strategy's state names its chain), instead of the primary lane carrying a reason that isn't its own.
        this.wait(view, errorMessage(err));
        this.bus.logThrottled(`sched:${laneKey(view)}`, 120_000, "warn", "scheduler", `${s.name}: ${CHAINS[view.chain].name}: ${errorMessage(err)}`, {
          strategyId: s.id,
        });
        failure ??= err;
      }
    }
    if (failure !== null) throw failure;
    return created;
  }

  /** Queues what a key's run planned, if the limit for buying by keys has room for all of it (ADR 0009). */
  private async commitForKey(strategyId: string, planned: PlannedBatch[], forced: boolean, key: KeyBuyer): Promise<string[]> {
    const spends = planned.map(({ s, group, plan }) => ({ s, group, plan, usdPerUnit: new Map<string, number>() }));
    for (const { s, group, plan, usdPerUnit } of spends) {
      if (group.simulated) continue;
      for (const asset of new Set([...plan.pot.keys(), ...[...plan.reserved.values()].flat().map((c) => c.asset)])) {
        const unit = 10n ** BigInt(await this.catalog.decimals(s.chain, asset));
        const usd = await this.prices.limitValueUsd(s.chain, asset, unit).catch(() => null);
        if (usd === null) throw noBuyPrice();
        usdPerUnit.set(asset, usd / Number(unit));
      }
    }
    // Nothing is awaited from here on: the bounds and the limit read now still hold when the last batch is queued.
    assertKeyStrategy(this.store, key.keyId, strategyId);
    let total = 0;
    let buys = false;
    const batches = spends.map(({ s, group, plan, usdPerUnit }) => {
      const counted = countedShare(this.store, key.mode, [...plan.credits, ...[...plan.reserved.values()].flat()]);
      const usdOf = (asset: string, amount: bigint) => Number(amount) * (usdPerUnit.get(asset) ?? 0) * (1 - (counted.get(asset) ?? 0));
      const stable = STABLECOINS[s.chain]?.[0];
      for (const b of batchBuys(plan)) {
        const stays = b.leg.token === CASH && (!stable || isStable(s.chain, b.assetIn));
        if (group.simulated || b.kept || stays) continue;
        buys = true;
        total += usdOf(b.assetIn, b.amount);
      }
      if (plan.gasTopUp && !group.simulated) total += usdOf(plan.gasTopUp.asset, plan.gasTopUp.amount);
      return { s, group, plan, mark: group.simulated ? null : (asset: string, amount: bigint): KeyBuy => ({ ...key, usd: usdOf(asset, amount) }) };
    });
    if (buys || total > 0) assertKeyBuyLimit(this.store, key, total);
    const created: string[] = [];
    let failure: unknown = null;
    for (const { s, group, plan, mark } of batches) {
      try {
        created.push(...this.commitBatch(s, group.simulated, plan, forced, null, mark).ids);
        this.wait(s, null);
      } catch (err) {
        failure ??= err;
      }
    }
    if (failure !== null) throw failure;
    return created;
  }

  private async runLane(s: StrategyRow, force: RunForce, planned: PlannedBatch[] | null): Promise<string[]> {
    // Book-keeping only (nothing is bought or signed), so no pause, wallet switch or schedule holds it back.
    await this.keepCash(s);
    // A cooldown or a retry storm holds back the scheduled run, not one the owner or an agent forces; on a strategy with lanes it holds
    // back the lane it is about, and the others go on.
    if (force === false) {
      const paused = this.pausedReason(s);
      if (paused) return this.wait(s, paused);
    }
    const wallet = this.store.getWallet(s.walletId);
    if (!wallet?.enabled) return this.wait(s, this.because(s, "Wallet is disabled", "wallet"));
    const credits = await this.filterDust(s, this.potCredits(s));
    if (credits.length === 0) return this.wait(s, null);

    // The timer looking at money that has waited for a while: nobody waits for what it reads, so the own RPC endpoint is left alone
    // (RpcPool). New money, a changed strategy, a forced run, or a wait that may still pass by itself is read as what a buy waits for.
    const money = credits.map((c) => c.id).join();
    const before = this.looked.get(laneKey(s));
    const seen = before?.money === money ? before : { money, since: Date.now() };
    this.looked.set(laneKey(s), seen);
    const background = force === false && Date.now() - seen.since > URGENT_LOOK_MS;
    const read = <T>(fn: () => Promise<T>) => (background ? withRpcPriority(2, fn) : fn());

    const created: string[] = [];
    for (const group of await this.groups(s, credits)) {
      // Buys that would wait unsigned behind a locked vault are not planned: the money stays in the pot, nothing queues up.
      if (!group.simulated && this.cantSign(s.chain)) {
        this.wait(s, this.because(s, "The vault is locked: buys can't be signed until it is unlocked; the money stays in the pot", "locked"));
        continue;
      }
      const plan = await read(() => this.planSpendable(s, group, force !== false, force === "owner"));
      if (typeof plan === "string") {
        this.wait(s, plan);
        continue;
      }
      // On its own schedule only: a run the owner or a key asks for buys now.
      const dear = force === false && !group.simulated ? this.gasHeld(s, plan) : null;
      if (dear) {
        this.wait(s, dear);
        continue;
      }
      // A batch of kept money alone brings no refill with it, so a wallet that can't pay its fees would refuse every buy and plan it again
      // after the pause for as long as the coin is missing (seen 2026-12: 37 refused buys of one token). It waits instead.
      const noGas = force === false && !group.simulated && plan.credits.length === 0 ? await read(() => this.outOfGas(s)) : null;
      if (noGas) {
        const until = Date.now() + NO_GAS_PAUSE_MS;
        this.store.setKv(cooldownKey(s.id, s.lane), { until, reason: noGas });
        const reason = `Paused until ${new Date(until).toISOString().slice(11, 16)} UTC: ${noGas}`;
        this.wait(s, this.because(s, reason, "cooldown", { at: new Date(until).toISOString() }));
        continue;
      }
      if (planned) {
        planned.push({ s, group, plan });
        continue;
      }
      created.push(...this.commit(s, group, plan, force === "owner"));
      this.wait(s, null);
    }
    return created;
  }

  /** Why a batch that is ready waits for a cheaper network fee, with the time it is bought at the latest (ADR 0025); null: it is bought now. */
  private gasHeld(s: StrategyRow, plan: BatchPlan): string | null {
    const bought = [...plan.legs.map((l) => l.token).filter((t) => !plan.held.includes(t)), ...plan.reserved.keys()];
    const stocks = bought.some((t) => this.store.getToken(s.chain, plan.substitutes?.get(t) ?? t)?.assetClass === "stock");
    // A policy with no hours of its own still buys stocks best while the market is open: the wait ends before it closes either way.
    const open = (at: Date) => {
      const window = stockWindow(s.pricingPolicy, at, { extendedSource: this.catalog.references.hasExtendedSource() });
      return window.nextCheckAt === null && (window.effective === "STRICT_MARKET_HOURS" || window.effective === "EXTENDED_HOURS" || isUsMarketOpen(at));
    };
    const last = s.lane ? this.store.lastLaneBatchAt(s.id, isRemoteLane(s) ? s.chain : null) : this.store.lastBatchAt(s.id);
    const wait = gasHold({ store: this.store, chains: this.chains }, s, laneKey(s), {
      lastBatchAt: last ? Date.parse(last) : null,
      newMoneyAt: newMoneySince([...plan.credits, ...[...plan.reserved.values()].flat()]),
      stocksOpen: stocks ? open : null,
    });
    if (!wait) return null;
    return this.because(s, gasWaitReason(s.chain, wait), "gas", { haveUsd: plan.totalUsd, at: new Date(wait.until).toISOString() });
  }

  /** The executor's own floor for paying fees (clampToBalance), in its words, asked before a batch is planned; null: the wallet can pay. */
  private async outOfGas(s: StrategyRow): Promise<string | null> {
    const wallet = this.store.getWallet(s.walletId);
    if (!wallet || wallet.keySource === "contract") return null;
    const reserve = BigInt(this.store.getSettings().gasReserve[s.chain] ?? CHAINS[s.chain].defaultGasReserve);
    const native = await this.chains
      .get(s.chain)
      .getBalance(wallet.address, NATIVE)
      .catch(() => null);
    if (native === null) return null;
    if (native >= reserve / 4n) {
      clearNoGas(this.store, s.id, s.chain);
      return null;
    }
    const reason = `Not enough ${CHAINS[s.chain].nativeSymbol} for network fees`;
    warnNoGas(this.store, this.bus, s.id, s.chain, reason);
    return reason;
  }

  /**
   * Books the stablecoin share of the deposits that landed on this lane's wallet (planner.ts) as cash kept: the money stays on the
   * wallet as it is, so there is nothing to buy or sign. A batch of its own consumes the credits and records their value, which is
   * where cashHeldUsd and the reconciliation read cash from. It has no basket, so it is not a run of the lane: an interval schedule
   * doesn't move for it.
   */
  private async keepCash(s: StrategyRow): Promise<void> {
    const credits = await this.filterDust(s, this.store.keptCashCredits(s.id, s.walletId));
    for (const group of await this.groups(s, credits)) {
      // Without a price the value would be recorded as 0 for good: it is booked on a later pass.
      if (group.usd === null) continue;
      const batchId = randomUUID();
      this.store.transaction(() => {
        const ids = group.credits.map((c) => c.id);
        if (this.store.consumeCredits(ids, batchId) !== ids.length) throw new Error("Pot changed while planning; will retry");
        this.store.insertBatch({
          id: batchId,
          strategyId: s.id,
          basketId: null,
          totalUsd: group.usd,
          plan: {
            legs: [{ token: CASH, shareBps: 10_000, targetWeightBps: 10_000 }],
            simulated: group.simulated,
            cashKeptUsd: group.simulated ? 0 : group.usd,
            pot: Object.fromEntries([...group.byAsset].map(([asset, amount]) => [asset, amount.toString()])),
            ...(isRemoteLane(s) ? { lane: s.chain } : {}),
          },
        });
      });
    }
  }

  /**
   * Read-only: what the next batch would look like now (for previews), on the current configuration, whether the strategy is on
   * or off. Informational: tokens that wait (session, set aside) keep their legs, and the preview's checks say why each waits.
   */
  async preview(strategy: StrategyRow): Promise<BatchPlan | string> {
    const s = this.primaryLane(strategy);
    const groups = await this.groups(s, this.potCredits(s));
    const group = groups.find((g) => !g.simulated) ?? groups[0];
    if (!group) return "The pot is empty";
    return this.planSpendable(s, group, true, true, true);
  }

  /** Forgets why a strategy waited: its configuration changed, or it was switched off (the next tick says it again). */
  forget(strategyId: string): void {
    this.waiting.delete(strategyId);
    for (const key of [...this.looked.keys()]) if (key === strategyId || key.startsWith(`${strategyId}:`)) this.looked.delete(key);
    for (const key of [...this.waiting.keys()]) if (key.startsWith(`${strategyId}:`)) this.waiting.delete(key);
  }

  /**
   * Read-only: the batch the scheduler would plan now on its own (schedule, minimum batch and US session included), from the real
   * money of the pot, or why it would wait. What the readiness of each token is worked out from.
   */
  async scheduledPlan(strategy: StrategyRow): Promise<BatchPlan | string> {
    const s = this.primaryLane(strategy);
    const groups = await this.groups(s, this.potCredits(s));
    const group = groups.find((g) => !g.simulated);
    if (!group) return "The pot is empty";
    return this.planSpendable(s, group, false, false);
  }

  /**
   * Read-only: what a buy has to be worth right now, from the network fee of the assets the pot pays with (the chain's first
   * stablecoin when it is empty), and what is kept in the pot for each basket item. The readiness view reports it per token.
   */
  async tokenMinimums(strategy: StrategyRow): Promise<TokenMinimums> {
    const s = this.primaryLane(strategy);
    const open = this.potCredits(s).filter((c) => !c.simulated);
    const reservedUsd = new Map<string, number>();
    for (const c of open) {
      if (c.reservedFor === null) continue;
      const usd = await this.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null);
      if (usd !== null) reservedUsd.set(c.reservedFor, (reservedUsd.get(c.reservedFor) ?? 0) + usd);
    }
    const assets = new Set(open.map((c) => c.asset));
    const stable = STABLECOINS[s.chain]?.[0];
    if (assets.size === 0 && stable) assets.add(stable);
    const venueUsd = new Map<string, number>();
    const active = safeActive(s, new Date());
    for (const { token } of (active && laneBasket(this.store, s, active.basketId)?.items) || []) {
      const need = this.venueNeed(s, token);
      if (need !== null) venueUsd.set(token, need);
    }
    if (assets.size === 0) return { technicalUsd: null, economicUsd: null, reservedUsd, venueUsd, note: "no asset pays for buys here" };
    const fees = await this.assetFees(s, new Map([...assets].map((a) => [a, 0])));
    if (typeof fees === "string") return { technicalUsd: null, economicUsd: null, reservedUsd, venueUsd, note: fees };
    // The smallest buy any of the pot's assets can make: the cheapest network fee sets it.
    const smallest = (pct: number) => Math.max(s.minTradeUsd ?? 0, Math.min(...fees.map((f) => minBuyUsd(f.feeUsd, pct))));
    // A shared fee budget lets one buy pay up to its per-buy cap; the batch's own budget is checked over the basket (basketMinimum).
    const pooled = pooledFees(s);
    return {
      technicalUsd: smallest(pooled ? legFeePct(s) : s.maxFeePct),
      economicUsd: smallest(pooled ? legFeePct(s) : planFeePct(s)),
      reservedUsd,
      venueUsd,
      note: null,
      legFeeUsd: Math.min(...fees.map((f) => f.feeUsd)),
    };
  }

  /** USD of the pot's real money, or of its test money (`simulated`): null without a price for every asset of it; 0 when empty. */
  async potUsd(strategy: StrategyRow, simulated = false): Promise<number | null> {
    const s = this.primaryLane(strategy);
    const credits = this.potCredits(s).filter((c) => c.simulated === simulated);
    if (credits.length === 0) return 0;
    return (await this.potOf(s, credits, simulated)).usd;
  }

  state(s: StrategyRow): Omit<StrategyState, "pot" | "potUsd" | "lanes"> {
    const now = new Date();
    // The lanes of a strategy on several chains each have a view; one on a single chain is its own.
    const views = s.lane ? [s] : laneViews(this.store, s);
    const active = safeActive(s, now);
    // An interval runs per lane: a lane's next run follows its own last batch (as planFree decides), not the strategy's.
    const nextRunAt = nextRunOf(this.store, s)?.toISOString() ?? null;
    return {
      activeBasketId: active?.basketId ?? null,
      nextBasketAt: active?.nextSwitchAt?.toISOString() ?? null,
      nextRunAt,
      nextRuns: upcomingRuns(s.schedule, now).map((at) => at.toISOString()),
      lastBatchAt: this.store.lastBatchAt(s.id),
      waitingReason: this.waitingReason(s, views),
      retryAt: this.retryAt(s),
      stockWaits: (views.length ? views : [s]).flatMap((v) => stockWaits(this.store, this.health ?? null, v, this.catalog.references.coverage(), now)),
    };
  }

  /** When the first token set aside after a failed buy is looked at again, while the pot holds money for it; null: nothing to try by hand. */
  private retryAt(s: StrategyRow, now = Date.now()): string | null {
    if (!this.health || this.potCredits(s).length === 0) return null;
    let first: number | null = null;
    for (const [chain, tokens] of strategyTokens(this.store, s)) {
      for (const token of tokens) {
        const hold = this.health.blockedFor(chain, token, s, now);
        if (hold && RETRY_BY_HAND.has(hold.reasonCode ?? "")) first = Math.min(first ?? hold.nextCheckAt, hold.nextCheckAt);
      }
    }
    return first === null ? null : new Date(first).toISOString();
  }

  /** The owner asked to buy now: what failed buys set aside is tried at once. The failure counts stay, so another failure waits longer. */
  releaseFailed(s: StrategyRow): void {
    for (const [chain, tokens] of strategyTokens(this.store, s)) this.health?.release(chain, tokens, RETRY_BY_HAND);
  }

  // -------------------------------------------------------------------------------------------

  /** Why a lane (or a strategy on one chain) is paused now: a cooldown that holds it back, or its own retry storm; null when it may run. */
  private pausedReason(s: StrategyRow): string | null {
    const pause = this.cooldown(s);
    return pause ? this.because(s, pause.reason, "cooldown", { at: pause.at }) : this.retryStorm(s);
  }

  /** The pause that a round of this lane on its own waits out (the owner's own run doesn't), or null. */
  cooldown(s: StrategyRow): { reason: string; at: string } | null {
    for (const key of cooldownKeysOf(s)) {
      const cooldown = this.store.getKv<{ until: number; reason: string }>(key);
      if (!cooldown || cooldown.until <= Date.now()) continue;
      const at = new Date(cooldown.until).toISOString();
      return { reason: `Paused until ${at.slice(11, 16)} UTC: ${cooldown.reason}`, at };
    }
    return null;
  }

  /** Pauses a lane caught in a retry storm (see STORM_MIN_BUYS; a lane counts the buys of its own chain) and says why; null when there is none. */
  private retryStorm(s: StrategyRow): string | null {
    const now = Date.now();
    const { created, confirmed } = this.store.buyOutcomesSince(s.id, new Date(now - STORM_WINDOW_MS).toISOString(), s.lane ? s.chain : undefined);
    if (created < STORM_MIN_BUYS || confirmed > 0) return null;
    const until = now + STORM_PAUSE_MS;
    const reason = `retry storm: ${created} buys planned in the last hour and none went through; the money stays in the pot`;
    this.store.setKv(cooldownKey(s.id, s.lane), { until, reason });
    this.bus.logThrottled(`storm:${laneKey(s)}`, STORM_PAUSE_MS, "warn", "scheduler.retry_storm", `${s.name}: ${reason}`, { strategyId: s.id, created });
    return `Paused until ${new Date(until).toISOString().slice(11, 16)} UTC: ${reason}`;
  }

  private wait(s: StrategyRow, reason: string | null): string[] {
    const key = laneKey(s);
    const known = this.waiting.get(key);
    this.waiting.set(key, reason);
    // A wait is kept with its code and figures, so the panel says the same after a restart as before it.
    if (known !== reason) {
      const coded = this.coded.get(key);
      const note: WaitNote | null = reason === null ? null : coded?.reason === reason ? coded : { reason, wait: waitRecord("other") };
      const stored = this.store.getKv<WaitNote>(potWaitKey(key));
      if (JSON.stringify(stored) !== JSON.stringify(note)) this.store.setKv(potWaitKey(key), note);
    }
    return [];
  }

  /** Names a reason's code and figures, for the lane's wait record; the text is what the plan answers with. */
  private because(s: StrategyRow, reason: string, code: WaitCode, figures: Partial<Omit<WaitRecord, "code">> = {}, oneToken = false): string {
    const note: WaitNote = { reason, wait: waitRecord(code, figures), ...(oneToken ? { oneToken } : {}) };
    if (this.asked.has(s)) this.asked.set(s, note);
    else this.coded.set(laneKey(s), note);
    return reason;
  }

  /**
   * What a lane's pot would still be short of for its first buy with `arrivingUsd` more in it, by the plan its batch would be made by; null
   * when it would buy, or when it is not its size that would hold it. The schedule and the market are left out: they are not about the size.
   */
  async shortOnArrival(lane: StrategyRow, simulated: boolean, arrivingUsd: number): Promise<PotNeed | null> {
    const s = { ...lane };
    const pot = this.potCredits(s).filter((c) => c.simulated === simulated);
    const coins = ["USDT", "USDC"] as const;
    const asset =
      pot.find((c) => coins.some((k) => laneCoinAddress(s.chain, k) === c.asset))?.asset ??
      laneCoinAddress(s.chain, "USDT") ??
      laneCoinAddress(s.chain, "USDC");
    const decimals = asset && isRelayChain(s.chain) ? relayStable(s.chain, asset)?.decimals : undefined;
    if (!asset || decimals === undefined || !(arrivingUsd > 0)) return null;
    const arriving: CreditRow = {
      id: "arriving",
      strategyId: s.id,
      walletId: s.walletId,
      depositId: null,
      asset,
      amount: ((BigInt(Math.floor(arrivingUsd * 1e6)) * 10n ** BigInt(decimals)) / 1_000_000n).toString(),
      simulated,
      reservedFor: null,
      createdAt: new Date().toISOString(),
    };
    const group = await this.potOf(s, [...pot, arriving], simulated);
    const min = minBatchOf(s) ?? 0;
    if (group.usd !== null && group.usd < min) return { minUsd: min, haveUsd: group.usd };
    // Test money pays no fees: any size buys.
    if (simulated) return null;
    this.asked.set(s, null);
    const plan = await this.plan(s, group, true, true);
    const note = this.asked.get(s);
    if (typeof plan !== "string" || note?.reason !== plan || note.wait.code !== "size") return null;
    const { haveUsd, needUsd } = note.wait;
    if (haveUsd === null || needUsd === null) return null;
    return { minUsd: needUsd, haveUsd, ...(note.oneToken ? { oneToken: note.oneToken } : {}) };
  }

  /** Why a lane's pot waits, as last found, before or after a restart; null when nothing holds it. */
  potWait(lane: StrategyRow): WaitNote | null {
    return this.store.getKv<WaitNote>(potWaitKey(laneKey(lane)));
  }

  /** Why a strategy waits: its own lane's reason first, else the first other lane that waits, with the chain named. */
  private waitingReason(s: StrategyRow, views: StrategyRow[]): string | null {
    const own = this.waiting.get(laneKey(s)) ?? null;
    if (own || s.lane) return own;
    for (const v of views) {
      const reason = isRemoteLane(v) ? this.waiting.get(laneKey(v)) : null;
      if (reason) return `${CHAINS[v.chain].name}: ${reason}`;
    }
    return null;
  }

  /** What a pot is made of: a lane's own spendable credits (not the money owed to another lane), or every open credit on a single chain. */
  private potCredits(s: StrategyRow): CreditRow[] {
    return s.lane ? this.store.spendableCredits(s.id, s.walletId) : this.store.openCredits(s.id);
  }

  /** A strategy with lanes read as its own chain's lane: what a plan, a preview or a minimum is worked out on. */
  private primaryLane(s: StrategyRow): StrategyRow {
    const primary = s.lane ? null : this.store.lanesOf(s)[0];
    return primary ? laneView(s, primary) : s;
  }

  /** Credits from deposits under minDepositUsd are set aside for good (dust and spam transfers), the deposit's other parts with them. */
  private async filterDust(s: StrategyRow, credits: CreditRow[]): Promise<CreditRow[]> {
    if (s.minDepositUsd === null) return credits;
    const keep: CreditRow[] = [];
    for (const c of credits) {
      const d = c.depositId ? this.store.getDeposit(c.depositId) : null;
      if (!d || !setAsideDust(this.store, this.bus, s, d.id, await this.depositUsd(d))) keep.push(c);
    }
    return keep;
  }

  /** What a deposit is worth against minDepositUsd: the monitor's value, else its price now. The lane funder asks the same. */
  async depositUsd(d: Pick<DepositRow, "usdValue" | "chain" | "asset" | "amount">): Promise<number | null> {
    return d.usdValue ?? (await this.prices.valueUsd(d.chain, d.asset, BigInt(d.amount)).catch(() => null));
  }

  /** Simulated (test) money is never mixed with real money: separate batches, always paper. */
  private async groups(s: StrategyRow, credits: CreditRow[]): Promise<PotGroup[]> {
    const real: CreditRow[] = [];
    const sim: CreditRow[] = [];
    for (const c of credits) (c.simulated || (c.depositId && this.store.getDeposit(c.depositId)?.simulated) ? sim : real).push(c);
    const out: PotGroup[] = [];
    for (const [simulated, list] of [
      [false, real],
      [true, sim],
    ] as const) {
      if (list.length) out.push(await this.potOf(s, list, simulated));
    }
    return out;
  }

  /** Credits as a pot: per asset, with USD values (null when one has no price). */
  private async potOf(s: StrategyRow, credits: CreditRow[], simulated: boolean): Promise<PotGroup> {
    const byAsset = new Map<string, bigint>();
    for (const c of credits) byAsset.set(c.asset, (byAsset.get(c.asset) ?? 0n) + BigInt(c.amount));
    let usdByAsset: Map<string, number> | null = new Map();
    for (const [asset, amount] of byAsset) {
      const v = await this.prices.valueUsd(s.chain, asset, amount).catch(() => null);
      if (v === null) usdByAsset = null;
      else usdByAsset?.set(asset, v);
    }
    const usd = usdByAsset ? [...usdByAsset.values()].reduce((sum, v) => sum + v, 0) : null;
    return { simulated, credits, byAsset, usdByAsset, usd };
  }

  /**
   * The plan, without the chain's coin the wallet can't spare above its gas reserve: the executor would refuse that part and give it back,
   * and the next tick would plan it again. It stays open in the pot, whole, until more coin arrives.
   */
  private async planSpendable(s: StrategyRow, group: PotGroup, force: boolean, ownerForced: boolean, informational = false): Promise<BatchPlan | string> {
    const plan = await this.plan(s, group, force, ownerForced, informational);
    if (typeof plan === "string" || group.simulated) return plan;
    const spent = new Set([...plan.credits, ...[...plan.reserved.values()].flat()].filter((c) => c.asset === NATIVE).map((c) => c.id));
    const room = spent.size > 0 ? await this.spareCoin(s) : null;
    if (room === null) return plan;
    let left = room;
    let cut = false;
    const credits: CreditRow[] = [];
    for (const c of group.credits) {
      if (!spent.has(c.id)) {
        credits.push(c);
        continue;
      }
      const amount = BigInt(c.amount);
      const part = amount < left ? amount : left;
      left -= part;
      if (part < amount) cut = true;
      if (part > 0n) credits.push({ ...c, amount: part.toString() });
    }
    if (!cut) return plan;
    if (credits.length === 0) return `Waiting for more ${CHAINS[s.chain].nativeSymbol}: what the pot holds is within the gas reserve`;
    return this.plan(s, await this.potOf(s, credits, false), force, ownerForced, informational);
  }

  /** The chain's coin the lane's wallet can spend above its gas reserve and what is already planned from it; null: unknown, or a vault (its operator pays gas). */
  private async spareCoin(s: StrategyRow): Promise<bigint | null> {
    const wallet = this.store.getWallet(s.walletId);
    if (!wallet || wallet.keySource === "contract") return null;
    const balance = await this.chains
      .get(s.chain)
      .getBalance(wallet.address, NATIVE)
      .catch(() => null);
    if (balance === null) return null;
    const planned = this.store.db
      .prepare(
        "SELECT COALESCE(json_extract(params, '$.forwardAsked'), amount_in) AS amount_in FROM executions WHERE wallet_id = ? AND asset_in = ? AND status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted', 'held') AND COALESCE(json_extract(params, '$.simulated'), 0) = 0",
      )
      .all(wallet.id, NATIVE) as { amount_in: string }[];
    const reserve = BigInt(this.store.getSettings().gasReserve[s.chain] ?? CHAINS[s.chain].defaultGasReserve);
    const spare = planned.reduce((rest, e) => rest - BigInt(e.amount_in), balance - reserve);
    return spare > 0n ? spare : 0n;
  }

  /**
   * Plans a batch from the pot. Money reserved for a token (policy "keep": an earlier batch couldn't buy it) is spent only on that
   * token, once it can be bought and the reserve is worth a buy within the fee limit; the rest of the pot is split as usual. Money
   * reserved for a token no longer in the basket is free again.
   */
  private async plan(s: StrategyRow, group: PotGroup, force: boolean, ownerForced: boolean, informational = false): Promise<BatchPlan | string> {
    // Read before anything is waited for: commitBatch compares it with what holds by then.
    const configuration = configFingerprint(this.store, s);
    const plan = await this.planPot(s, group, force, ownerForced, informational);
    return typeof plan === "string" ? plan : { ...plan, configuration };
  }

  private async planPot(s: StrategyRow, group: PotGroup, force: boolean, ownerForced: boolean, informational: boolean): Promise<PlanDraft | string> {
    const keep = s.unavailableFunds !== "redistribute";
    // Money an earlier plan kept for a token is that token's only while the plan's configuration holds (replan.ts): after a change
    // of basket, weights or rules it is free money again, split by the current configuration.
    const stale = new Set(staleReservations(this.store, s, group.credits).map((c) => c.id));
    const reservedAll = group.credits.filter((c) => c.reservedFor !== null && !stale.has(c.id));
    if (reservedAll.length === 0) return this.planWorth(s, group, force, ownerForced, keep);
    const active = safeActive(s, new Date());
    const basket = active ? laneBasket(this.store, s, active.basketId) : null;
    if (!basket) return "The active basket no longer exists";
    // Kept for a token of any basket of a rotation: its money doesn't become today's (as stillOwed has it), and it is bought once it is
    // enough, whichever basket the day has.
    const items = [...basket.items, ...this.otherBasketItems(s, basket)];
    const listed = new Set(items.map((i) => i.token));
    const freeCredits = group.credits.filter((c) => c.reservedFor === null || stale.has(c.id) || !listed.has(c.reservedFor) || c.reservedFor === CASH);
    const base =
      freeCredits.length > 0
        ? await this.planWorth(s, await this.potOf(s, freeCredits, group.simulated), force, ownerForced, keep, reservedAll)
        : "The pot is empty";
    const held = new Set(typeof base === "string" ? [] : [...base.held, ...base.setAside]);
    const kept = reservedAll.filter((c) => listed.has(c.reservedFor!) && c.reservedFor !== CASH && (informational || !held.has(c.reservedFor!)));
    const feeRatios = this.feeRatios(s);
    const joins = typeof base === "string" ? new Map<string, Set<string>>() : this.joinedBuys(s, base);
    // A preview shows every reserved token's buy (its checks then say why it waits); a batch only those it can make now.
    const ready = informational ? this.byToken(kept) : await this.reservedReady(s, group.simulated, kept, ownerForced, items, joins, feeRatios);
    if (!informational) this.withinAssetLimit(s, typeof base === "string" ? null : base, ready);
    const substitutes = new Map(typeof base === "string" ? [] : (base.substitutes ?? []));
    for (const token of ready.keys()) {
      const item = items.find((i) => i.token === token);
      const bought = group.simulated || !item ? token : this.actualToken(s, item);
      if (bought && bought !== token) substitutes.set(token, bought);
    }
    if (ready.size === 0) {
      if (freeCredits.length > 0) return base;
      // Only reserved money, none of it spendable now: one line for why, the tokens counted, not listed one by one.
      const waiting = [...new Set(reservedAll.map((c) => c.reservedFor!))];
      const holds = group.simulated ? [] : this.setAside(s, waiting);
      const names = waiting.map((t) => this.store.getToken(s.chain, t)?.symbol ?? t.slice(0, 6));
      const stocks = waiting.filter((t) => this.store.getToken(s.chain, t)?.assetClass === "stock");
      const gate = this.stockWindow(s);
      const sessionWait = !gate.open && stocks.length === waiting.length;
      const who = waiting.length > 3 ? `${waiting.length} tokens (${names.slice(0, 3).join(", ")}, ...)` : names.join(", ");
      if (sessionWait) {
        const reason = `Waiting for the US market session: the pot's money is kept for ${who}; next check ${utcMinute(gate.nextCheckAt!)} UTC`;
        return this.because(s, reason, "market", { haveUsd: group.usd, at: gate.nextCheckAt!.toISOString() });
      }
      // Those whose money doesn't make up the smallest order of their venue yet: how much of it is there.
      const growing = group.simulated ? [] : await this.growing(s, reservedAll, new Set(holds.map((h) => h.token)));
      const first = growing[0];
      if (first && growing.length === waiting.length) {
        const list = growing.slice(0, 3).map((g) => g.text);
        const more = growing.length > 3 ? `, and ${growing.length - 3} more` : "";
        const figures = { haveUsd: first.haveUsd, needUsd: first.needUsd };
        return this.because(s, `Accumulating for the smallest order of their venue: ${list.join(", ")}${more}`, "size", figures, true);
      }
      const why = firstReasons([...holds, ...growing].map((h) => h.text));
      return `Waiting: the pot's money is kept for ${who} until ${waiting.length > 1 ? "they" : "it"} can be bought${why.length ? ` (${why.join("; ")})` : ""}`;
    }
    const legOf = (token: string): Leg => ({
      token,
      shareBps: 0,
      targetWeightBps: items.find((i) => i.token === token)?.weightBps ?? 0,
      currentWeightBps: null,
    });
    const reservedUsd = async () => {
      let sum = 0;
      for (const credits of ready.values())
        for (const c of credits) sum += (await this.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null)) ?? 0;
      return sum;
    };
    if (typeof base !== "string") {
      const legs = [...base.legs, ...[...ready.keys()].filter((t) => !base.legs.some((l) => l.token === t)).map(legOf)];
      return { ...base, legs, reserved: ready, substitutes, totalUsd: base.totalUsd === null ? null : base.totalUsd + (await reservedUsd()) };
    }
    // Nothing free to plan now: a batch of the reserves alone.
    const fees = await this.assetFees(s, new Map([...ready.values()].flat().map((c) => [c.asset, 0])));
    const feeUsd = typeof fees === "string" ? null : fees.reduce((sum, f) => sum + f.feeUsd, 0);
    return {
      basketId: basket.id,
      basketItems: JSON.stringify(basket.items),
      totalUsd: await reservedUsd(),
      feeEstimateUsd: feeUsd === null ? null : feeUsd * ready.size,
      minLegUsd: null,
      legs: [...ready.keys()].map(legOf),
      pot: new Map(),
      credits: [],
      potUsd: null,
      owed: null,
      gasTopUp: null,
      cashKeptUsd: 0,
      waitForOpen: null,
      setAside: [],
      rentNative: 0n,
      rentWaits: [],
      held: [],
      reserved: ready,
      substitutes,
    };
  }

  /**
   * Holds a batch to maxAssetsPerBuy with the kept money it spends counted too: tokens it doesn't buy anyway get the places left, the
   * rest stay kept. They go in the next tick: a batch of kept money alone doesn't wait for the schedule.
   */
  private withinAssetLimit(s: StrategyRow, base: PlanDraft | null, ready: Map<string, CreditRow[]>): void {
    if (typeof s.maxAssetsPerBuy !== "number") return;
    const buys = (token: string) => token !== CASH && [...base!.pot.keys()].some((asset) => !staysKept(base!, token, asset));
    const bought = new Set(base?.legs.map((l) => l.token).filter(buys));
    for (const token of [...ready.keys()]) {
      if (bought.has(token)) continue;
      if (bought.size < s.maxAssetsPerBuy) bought.add(token);
      else ready.delete(token);
    }
  }

  /** The items of a rotation's other baskets, on this lane's chain, that the active one doesn't list. */
  private otherBasketItems(s: StrategyRow, active: { items: BasketItem[] }): BasketItem[] {
    if (s.allocation.mode === "basket") return [];
    const seen = new Set(active.items.map((i) => i.token));
    const others = s.allocation.basketIds.flatMap((id) => laneBasket(this.store, s, id)?.items ?? []);
    return others.filter((i) => !seen.has(i.token) && seen.add(i.token));
  }

  /** What a buy of a basket item has to reach first because of its venue's smallest order, USD; null when nothing holds it (engine/venue-minimum.ts). */
  private venueNeed(s: StrategyRow, item: string, buyUsd = 0, converted = false): number | null {
    return venueMinimum({ store: this.store, driver: this.chains.get(s.chain), health: this.health }, s, item, buyUsd, converted)?.needUsd ?? null;
  }

  /** The tokens whose kept money waits for their venue's smallest order, the one nearest to it first. A token set aside waits for its own reason. */
  private async growing(s: StrategyRow, reserved: CreditRow[], setAside: Set<string>): Promise<(SliceWait & { token: string; text: string })[]> {
    const out: (SliceWait & { token: string; text: string })[] = [];
    for (const [token, credits] of this.byToken(reserved)) {
      if (setAside.has(token)) continue;
      const needUsd = this.venueNeed(s, token);
      const pot = needUsd === null ? null : await this.potOf(s, credits, false);
      if (needUsd === null || !pot?.usdByAsset) continue;
      // Each asset is a swap of its own: the one nearest to the minimum is the one that gets there.
      const haveUsd = Math.max(...pot.usdByAsset.values());
      const symbol = this.store.getToken(s.chain, token)?.symbol ?? token.slice(0, 6);
      out.push({ token, haveUsd, needUsd, text: `${symbol} ${usdText(haveUsd)} of ${usdText(needUsd)}` });
    }
    return out.sort((a, b) => b.haveUsd / b.needUsd - a.haveUsd / a.needUsd);
  }

  /** Whether the strategy's pricing policy lets a stock buy start now, from the clock alone (engine/pricing-policy.ts). */
  private stockWindow(s: StrategyRow) {
    return stockWindow(s.pricingPolicy, new Date(), { extendedSource: this.catalog.references.hasExtendedSource() });
  }

  /**
   * The reserved credits that can be spent now, per token: the token isn't set aside, a stock is in its session (or the owner forced
   * the run), and the reserve of each input asset is worth a buy within the fee limit (simulated money pays no fees).
   */
  private byToken(credits: CreditRow[]): Map<string, CreditRow[]> {
    const out = new Map<string, CreditRow[]>();
    for (const c of credits) out.set(c.reservedFor!, [...(out.get(c.reservedFor!) ?? []), c]);
    return out;
  }

  private async reservedReady(
    s: StrategyRow,
    simulated: boolean,
    credits: CreditRow[],
    ownerForced: boolean,
    items: BasketItem[],
    /** The buys of this batch the kept money can go along with: token → the coins they spend. */
    joins: ReadonlyMap<string, ReadonlySet<string>>,
    feeRatios: ReadonlyMap<string, number>,
  ): Promise<Map<string, CreditRow[]>> {
    const out = new Map<string, CreditRow[]>();
    const gather = gathers(s);
    const feePct = planFeePct(s);
    for (const [token, list] of this.byToken(credits)) {
      // The token itself, or the alternative bought in its place while it is set aside; none of them available: it waits.
      const item = items.find((i) => i.token === token) ?? { token };
      const bought = simulated ? token : this.actualToken(s, item);
      if (bought === null || this.keptMoneyWaits(s, token, bought, ownerForced)) continue;
      const along = joins.get(token);
      if (simulated) {
        out.set(token, list);
        continue;
      }
      const pot = await this.potOf(s, list, false);
      if (!pot.usdByAsset) continue;
      const venueNeed = this.venueNeed(s, bought);
      // Each asset is a swap of its own, so each has to make up the venue's smallest order, unless it joins a buy that does.
      if (venueNeed !== null) {
        const enough = ([asset, usd]: [string, number]) =>
          along?.has(asset) ||
          this.venueNeed(
            s,
            bought,
            usd,
            list.some((c) => c.asset === asset && c.convertedFrom),
          ) === null;
        pot.usdByAsset = new Map([...pot.usdByAsset].filter(enough));
        if (pot.usdByAsset.size === 0) continue;
      }
      const fees = await this.assetFees(s, pot.usdByAsset);
      if (typeof fees === "string") continue;
      // Worth a buy of its own: within the fee limit the mode plans with and, where kept money gathers, the minimum trade.
      const worth = (f: AssetFee) =>
        f.usd >= minBuyUsd(feeOnRoute(f, feeRatios.get(bought)), feePct) && (!gather || s.minTradeUsd === null || f.usd >= s.minTradeUsd);
      const fine = new Set(fees.filter((f) => along?.has(f.asset) || worth(f)).map((f) => f.asset));
      const spend = list.filter((c) => fine.has(c.asset));
      if (spend.length) out.set(token, spend);
    }
    return out;
  }

  /**
   * A token the batch buys anyway takes its kept money along, in the assets the batch spends: no swap is added, the buy is only larger.
   * Where kept money doesn't gather, only a token whose buys need more than the others' (a venue's minimum), or one that may have been planned
   * below a buy of its own (approvals are shared, a route's gas is weighed), has such money.
   */
  private joinedBuys(s: StrategyRow, base: PlanDraft): Map<string, Set<string>> {
    const joins = new Map<string, Set<string>>();
    for (const { token } of base.legs) {
      if (!gathers(s) && !this.sharesApprovals(s) && this.venueNeed(s, token) === null) continue;
      const assets = [...base.pot.keys()].filter((asset) => !staysKept(base, token, asset));
      if (assets.length) joins.set(token, new Set(assets));
    }
    return joins;
  }

  /**
   * Whether buys of this strategy share approvals (ChainDriver.sharesApprovals). Not a vault's, whose every swap approves inside itself, nor
   * the buys of a shared fee budget, which is split equally over them.
   */
  private sharesApprovals(s: StrategyRow): boolean {
    return this.chains.get(s.chain).sharesApprovals === true && !pooledFees(s) && this.store.getWallet(s.walletId)?.keySource !== "contract";
  }

  /** Per token, what its last quote's swap costs over a typical one: 1 or more. */
  private feeRatios(s: StrategyRow): Map<string, number> {
    const typical = this.sharesApprovals(s) ? this.chains.get(s.chain).typicalSwapGas : undefined;
    if (typical === undefined) return new Map();
    return new Map([...this.store.lastSwapRoutes(s.id, s.walletId)].map(([token, { gas }]) => [token, plannedFeeRatio(gas ?? 0, typical)]));
  }

  /** Whether money kept for a token can't be spent now whatever its size: a stock outside its session, or the pause after a slice (ADR 0004). Run now skips both. */
  private keptMoneyWaits(s: StrategyRow, token: string, bought: string, ownerForced: boolean): boolean {
    if (ownerForced) return false;
    if (!this.stockWindow(s).open && this.store.getToken(s.chain, bought)?.assetClass === "stock") return true;
    return sliceWaiting(this.store, s.id, s.chain, token);
  }

  /**
   * The token a basket item is bought as right now: its own, or (logical baskets) the first alternative the owner listed that is
   * not set aside, only while the item's own token is. Null when every representation is set aside.
   */
  private actualToken(s: StrategyRow, item: Pick<BasketItem, "token" | "alternatives">): string | null {
    if (!this.health) return item.token;
    return buyableAs(this.store, s.chain, item).find((t) => !this.health!.blockedFor(s.chain, t, s)) ?? null;
  }

  /**
   * A lane with money and no token to buy. When no basket of the strategy has one there (the chain left the basket while a transfer
   * was on its way, or a deposit landed with moves off), the money is the lane's free money (ADR 0011) and nothing moves it back:
   * the lane says so, with the sum, until the owner withdraws it or a basket buys there again.
   */
  private nothingToBuyHere(s: StrategyRow, usd: number | null, potLabel: string): string {
    const chain = CHAINS[s.chain].name;
    if (basketsTouch(this.store, s, s.chain)) return `The active basket has no tokens on ${chain}`;
    // Only takes deposits there (ADR 0031): the lane funder sets the money aside for the chains it buys on, while moves are on.
    if (s.depositChains.includes(s.chain))
      return s.laneTransfers
        ? this.because(s, `${potLabel} on ${chain} is about to be set aside for the chains this strategy buys on`, "ready", { haveUsd: usd })
        : this.because(s, `${potLabel} on ${chain} waits: this strategy only takes deposits there, and its moves between chains are off`, "off", {
            haveUsd: usd,
          });
    const reason = `No basket of this strategy has tokens on ${chain}: ${potLabel} stays on this wallet until it is withdrawn or a basket buys here again`;
    return this.because(s, reason, "other", { haveUsd: usd });
  }

  /**
   * "auto" counts only buys worth making (ADR 0024). Where that leaves a pot waiting that the count of ADR 0016 would spend (the one token
   * it chose can't be bought now: its venue's smallest order, its account's rent), the pot is planned by that count: nothing that bought
   * before waits, and a move between chains is asked for no more than it was.
   */
  private async planWorth(
    s: StrategyRow,
    group: PotGroup,
    force: boolean,
    ownerForced: boolean,
    keep: boolean,
    reserved: CreditRow[] = [],
  ): Promise<PlanDraft | string> {
    // Only with the ledger of what each token is owed (catch-up off): it is what gives a token left out its turn.
    const worth = s.maxAssetsPerBuy === "auto" && s.catchUpBps === 0 && !group.simulated;
    this.fewer.delete(s);
    const plan = await this.planFree(s, group, force, ownerForced, keep, reserved, worth);
    return typeof plan === "string" && this.fewer.delete(s) ? this.planFree(s, group, force, ownerForced, keep, reserved, false) : plan;
  }

  /** A split, noted when counting only buys worth making left it fewer legs than it would have had. */
  private split(s: StrategyRow, input: SplitInput): Leg[] {
    const legs = splitBatch(input);
    if (input.worth && legs.length < splitBatch({ ...input, worth: undefined }).length) this.fewer.add(s);
    return legs;
  }

  /**
   * The smallest legs of a batch for what it spends: each token's own where buys share approvals (sharedApprovals) and, with `worth`, the
   * larger ones of a buy worth making (worthFeePct).
   */
  private legMinimums(s: StrategyRow, routes: (fees: AssetFee[] | null, feePct?: FeeLimit) => Pick<SplitInput, "needs">, worth: boolean) {
    return (fees: AssetFee[] | null): Pick<SplitInput, "needs" | "worth"> => {
      if (!worth || !fees) return routes(fees);
      const feePct = (feeUsd: number) => worthFeePct(s, feeUsd);
      return { ...routes(fees), worth: { minLegUsd: Math.max(s.minTradeUsd ?? 0, legFloor(fees, feePct)), ...routes(fees, feePct) } };
    };
  }

  /**
   * "auto": a token whose money could only be kept now (set aside, or a buy its venue finds too small) takes no place in the batch while
   * what is due to it is itself below the smallest buy. It is owed it, and the money buys the others (ADR 0016).
   */
  private withoutLater(input: SplitInput, cantBuy: (token: string, dueUsd: number) => boolean): SplitInput {
    const due = splitBatch({ ...input, hold: true, maxLegs: Number.POSITIVE_INFINITY });
    const later = due.filter((l) => l.small && l.token !== CASH && cantBuy(l.token, (l.shareBps / 10_000) * (input.batchUsd ?? 0))).map((l) => l.token);
    return later.length > 0 && later.length < due.length ? { ...input, later: new Set(later) } : input;
  }

  private async planFree(
    s: StrategyRow,
    group: PotGroup,
    force: boolean,
    ownerForced: boolean,
    keep: boolean,
    reserved: CreditRow[] = [],
    worth = false,
  ): Promise<PlanDraft | string> {
    const usd = group.usd;
    const potLabel = usd === null ? "the pot" : `$${usd.toFixed(2)}`;
    if (!force) {
      const next = nextRunOf(this.store, s);
      if (next && next > new Date()) {
        const reason = `Next run ${next.toISOString().slice(0, 16).replace("T", " ")} UTC`;
        return this.because(s, reason, "nextBuy", { haveUsd: usd, at: next.toISOString() });
      }
      const min = minBatchOf(s);
      if (min !== null && min > 0) {
        if (usd === null) return "Waiting for a USD price to check the minimum batch";
        if (usd < min) return this.because(s, `Accumulating: ${potLabel} of $${min.toFixed(2)}`, "size", { haveUsd: usd, needUsd: min });
      }
    }

    const active = safeActive(s, new Date());
    const basket = active ? laneBasket(this.store, s, active.basketId) : null;
    if (!basket) return "The active basket no longer exists";
    // A lane whose chain the active basket has no tokens on has nothing to buy (a basket of a rotation, or one edited since).
    if (basket.items.length === 0) return this.nothingToBuyHere(s, usd, potLabel);

    for (const problem of basket.items.flatMap((i) => (i.token === CASH ? [] : wrongTokens(this.store, s.chain, i))))
      this.bus.logThrottled(
        `basket:wrong:${basket.id}:${problem}`,
        24 * 3_600_000,
        "warn",
        "baskets.wrong_token",
        `Basket '${basket.name}': ${problem}. Remove it from the basket.`,
        { basketId: basket.id, strategyId: s.id },
      );

    // Tokens set aside (no route, no reference price, a halt, …) get no leg until their next check; they keep their weight. Simulated
    // money skips this: it never asks the DEX for a route that could fail.
    const blocked = group.simulated
      ? []
      : this.setAside(
          s,
          basket.items.map((i) => i.token),
        );
    // Logical baskets: an item whose own token is set aside is bought as the first alternative the owner listed that isn't; never as
    // anything else. The plan keeps the item (its weight, what is owed and kept for it) and only the buy is of the alternative.
    const substitutes = new Map<string, string>();
    for (const b of blocked) {
      const item = basket.items.find((i) => i.token === b.token);
      const bought = item ? this.actualToken(s, item) : null;
      if (bought && bought !== b.token) substitutes.set(b.token, bought);
    }
    const setAside = blocked.filter((b) => !substitutes.has(b.token));
    const exclude = new Set(setAside.map((a) => a.token));
    const hold = holdsSmallLegs(s);
    const feePct = planFeePct(s);
    // A shared budget (portfolio, hybrid): a buy may pay up to legPct of itself as long as the batch stays within feePct of what it spends.
    const pooled = pooledFees(s);
    const legPct = legFeePct(s);
    if (basket.items.length > 0 && basket.items.every((i) => exclude.has(i.token) || i.weightBps <= 0)) {
      return `Waiting: no token of the basket can be bought right now (${firstReasons(setAside.map((a) => a.text)).join("; ")})`;
    }

    // Without catch-up the split is by weights alone: no holdings are read (or priced).
    const holdings =
      s.catchUpBps > 0
        ? holdingsInScope(
            foldAlternatives(await this.holdingsUsd(s), basket.items),
            s.allocation,
            basket.items.map((i) => i.token),
          )
        : null;
    // Money kept for a token until its venue takes the order is that token's already: left out, catch-up would send it the same share again.
    if (holdings && !group.simulated)
      for (const c of this.potCredits(s)) {
        if (c.reservedFor === null || c.simulated || !basket.items.some((i) => i.token === c.reservedFor) || this.venueNeed(s, c.reservedFor) === null)
          continue;
        const kept = await this.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null);
        if (kept !== null) holdings.set(c.reservedFor, (holdings.get(c.reservedFor) ?? 0) + kept);
      }

    // Real money pays network fees, and every swap of the batch has to stay within maxFeePct of what it spends: no leg is
    // planned below the fee of a buy over that limit. A run the owner forces is held to it too. Simulated deposits pay no fees.
    let fees: AssetFee[] | null = null;
    if (!group.simulated && group.usdByAsset) {
      const f = await this.assetFees(s, group.usdByAsset);
      if (typeof f === "string") return f;
      fees = f;
    }
    const legsWanted = Math.max(1, typeof s.maxAssetsPerBuy === "number" ? Math.min(basket.items.length, s.maxAssetsPerBuy) : basket.items.length);
    const floor = fees ? feeFloor(fees, legPct, legsWanted) : null;
    if (fees && !floor) return this.tooSmall(s, fees);
    const spend = floor ? new Set(floor.spend) : null;
    const pot = spend ? new Map([...group.byAsset].filter(([asset]) => spend.has(asset))) : group.byAsset;
    const credits = spend ? group.credits.filter((c) => spend.has(c.asset)) : group.credits;
    const spendFees = fees?.filter((f) => spend?.has(f.asset)) ?? null;
    const batchUsd = spendFees ? spendFees.reduce((sum, f) => sum + f.usd, 0) : usd;
    const needsOf = this.legMinimums(s, this.sharedApprovals(s, basket.items, substitutes, exclude, ownerForced), worth);
    // Catch-up off has no holdings to remember a token the floor left out: what it is owed does (real money only).
    const owes = spendFees !== null && s.catchUpBps === 0;
    let input: SplitInput = {
      items: basket.items,
      catchUpBps: s.catchUpBps,
      holdingsUsd: holdings,
      batchUsd,
      maxAssets: s.maxAssetsPerBuy,
      minLegUsd: Math.max(s.minTradeUsd ?? 0, floor?.minLegUsd ?? 0) || null,
      ...needsOf(spendFees),
      owedUsd: owes ? readOwed(this.store, laneKey(s)) : null,
      // Policy "redistribute": a token set aside gets no leg and its share goes to the others. "keep": it keeps its leg, which
      // buys nothing now: its money stays in the pot, reserved for it (held below).
      ...(!keep && exclude.size ? { exclude } : {}),
      ...(hold ? { hold: true } : {}),
    };
    // A shared budget: the buys made now pay at most feePct of what they spend, together. Without holding, the legs left out give their
    // share to the others, so the whole batch is spent and pays for floor(feePct of it / one buy's fee) legs.
    const pooledLegFeeUsd = spendFees?.reduce((sum, f) => sum + f.feeUsd, 0) ?? 0;
    const sharing = pooled && batchUsd !== null && pooledLegFeeUsd > 0;
    if (sharing && !hold) input = { ...input, maxLegs: Math.max(1, Math.floor(((feePct / 100) * batchUsd!) / pooledLegFeeUsd + 1e-9)) };
    if (s.maxAssetsPerBuy === "auto" && !group.simulated) {
      const cantBuy = (token: string, dueUsd: number) => exclude.has(token) || this.venueNeed(s, substitutes.get(token) ?? token, dueUsd) !== null;
      input = this.withoutLater(input, cantBuy);
    }
    let legs = this.split(s, input);
    if (sharing && hold) ({ input, legs } = keepToBudget(input, legs, pooledLegFeeUsd, feePct));
    // In every mode: a leg only one venue fills, below that venue's smallest order, keeps its share in the pot until it reaches it.
    // Each asset the batch spends is a swap of its own, so only the part of a leg that is too small is kept. What is kept for the token
    // already counts when it can go along (reservedReady). Marked again whenever the batch is split again.
    const keptUsd = new Map<string, number>();
    if (!group.simulated)
      for (const c of reserved) {
        const token = c.reservedFor!;
        if (this.venueNeed(s, token) === null || this.keptMoneyWaits(s, token, substitutes.get(token) ?? token, ownerForced)) continue;
        const value = await this.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null);
        const key = sliceKey(token, c.asset);
        if (value !== null) keptUsd.set(key, (keptUsd.get(key) ?? 0) + value);
      }
    const holdForVenue = (all: Leg[], spent: AssetFee[] | null): { legs: Leg[]; minimums: Map<string, SliceWait>; short: Set<string> } => {
      const minimums = new Map<string, SliceWait>();
      const short = new Set<string>();
      const marked = all.map((l) => {
        if (l.small || l.token === CASH || exclude.has(l.token) || !spent) return l;
        const parts = spent.filter((f) => f.usd > 0 && l.shareBps > 0);
        const under = parts.flatMap(({ asset, usd: assetUsd }) => {
          const ownUsd = (l.shareBps / 10_000) * assetUsd;
          const key = sliceKey(l.token, asset);
          const needUsd = this.venueNeed(s, substitutes.get(l.token) ?? l.token, ownUsd + (keptUsd.get(key) ?? 0));
          if (needUsd === null) return [];
          short.add(key);
          return [{ haveUsd: ownUsd, needUsd }];
        });
        if (under.length === 0) return l;
        minimums.set(
          l.token,
          under.reduce((a, b) => (b.haveUsd > a.haveUsd ? b : a)),
        );
        return under.length === parts.length ? { ...l, small: true as const } : l;
      });
      return { legs: marked, minimums, short };
    };
    let spentNow = spendFees;
    let minimums: Map<string, SliceWait>;
    let short: Set<string>;
    ({ legs, minimums, short } = holdForVenue(legs, spentNow));
    if (!legs.length) return this.nothingFits(s, input);

    // A gas refill comes out of the batch first, and the legs are fitted to the coin the wallet will have (fitCoin).
    let gasTopUp: BatchPlan["gasTopUp"] = null;
    let refillFeeUsd = 0;
    let refillNative = 0n;
    // A token new to the wallet needs an account first (Solana): its rent is a refundable deposit paid in the chain's coin, not a fee.
    // The refill is sized to cover it too.
    // Legs held for their size buy nothing now: they need no account and no refill.
    const buyingOf = (all: Leg[]) => all.filter((l) => !l.small);
    // Asked only about the size, nothing else is read: no account, no quote for a refill.
    const sizeOnly = this.asked.has(s);
    const rentOf = spendFees && !sizeOnly ? await this.accountRent(s, buyingOf(legs), substitutes) : null;
    if (typeof rentOf === "string") return rentOf;
    const rentWanted = rentOf ? buyingOf(legs).reduce((sum, l) => sum + (rentOf.get(l.token) ?? 0n), 0n) : 0n;
    if (spendFees && !sizeOnly && batchUsd !== null && buyingOf(legs).length > 0) {
      const replan = (next: SplitInput, spent: AssetFee[]) => holdForVenue(this.split(s, next), spent);
      const fitted = await this.fitCoin(s, { input, legs, pot, spendFees, batchUsd, rent: rentWanted, replan, needsOf });
      if (typeof fitted === "string") return fitted;
      if (fitted) ({ input, spentNow, legs, minimums, short, gasTopUp, refillFeeUsd, refillNative } = fitted);
    }

    // The rent of the accounts the batch opens has to fit what the wallet's coin can spare after the fees (and with the refill):
    // tokens whose account it can't pay for yet get no leg this time and stay owed; the others go ahead.
    let rentNative = 0n;
    let rentWaits: string[] = [];
    if (rentOf && rentWanted > 0n) {
      const fitted = await this.fitRent(s, input, legs, rentOf, pot, refillNative, keep, substitutes);
      if (typeof fitted === "string") return fitted;
      ({ input, legs, rent: rentNative, waits: rentWaits } = fitted);
    }
    // Legs left out for their rent may have been split again above, to the others.
    if (rentWaits.length > 0) {
      const unmarked = legs.map(({ small, ...l }): Leg => (small && !minimums.has(l.token) ? { ...l, small } : l));
      ({ legs, minimums, short } = holdForVenue(unmarked, spentNow));
    }

    // Stock legs buy only during the US session (tradingHours "market_hours"); the others buy as usual. Outside it the batch is
    // planned as always, and its stock legs become buys that may not start before the open: their share is spent on them, so the
    // batches of a closed weekend can't move it to the crypto legs. A batch of stock legs only waits in the pot, as it always
    // did. A run the owner forces skips this, like the schedule and the minimum batch (not the fee limit); a run an API key
    // forces does not.
    // Policy "keep": the legs of tokens set aside or waiting for coin buy nothing now; their share stays in the pot for them. So do the
    // legs held for their size (hold mode): each token keeps the share its weight gives it until that is worth a buy.
    const small = legs.filter((l) => l.small).map((l) => l.token);
    const held = legs.filter((l) => l.small || (keep && (exclude.has(l.token) || rentWaits.includes(l.token)))).map((l) => l.token);
    const buying = legs.filter((l) => !held.includes(l.token));
    if (buying.length === 0) {
      const onlySmall = small.length > 0 && setAside.length === 0 && rentWaits.length === 0;
      const nearest = [...minimums].sort(([, a], [, b]) => b.haveUsd / b.needUsd - a.haveUsd / a.needUsd)[0];
      if (onlySmall && nearest && minimums.size === small.length) {
        const [token, { haveUsd, needUsd }] = nearest;
        const symbol = this.store.getToken(s.chain, token)?.symbol ?? token.slice(0, 6);
        const reason = `Accumulating: ${potLabel} in the pot; the largest share, ${symbol}, is ${usdText(haveUsd)} of the ${usdText(needUsd)} its venue's smallest order needs`;
        return this.because(s, reason, "size", { haveUsd, needUsd }, true);
      }
      if (onlySmall) {
        const reason = `Accumulating: ${potLabel} in the pot, the share of each token is below the smallest buy (${usdText(input.minLegUsd ?? 0)}, network fee within ${feePct}%); it stays in the pot until the shares are worth a buy`;
        // The pot at which its largest share is worth a buy.
        const topBps = Math.max(...legs.map((l) => l.shareBps));
        const needUsd = input.minLegUsd === null || topBps <= 0 ? null : (input.minLegUsd * 10_000) / topBps;
        return this.because(s, reason, "size", { haveUsd: usd, needUsd, limitPct: feePct });
      }
      const why = [
        ...firstReasons(setAside.map((a) => a.text)),
        ...(rentWaits.length ? [`${rentWaits.length} token(s) wait for ${CHAINS[s.chain].nativeSymbol} for their accounts`] : []),
        ...(small.length ? [`${small.length} token(s) with a share below the smallest buy`] : []),
      ];
      return `Waiting: no token of this batch can be bought right now (${why.join("; ")}); the money stays in the pot`;
    }
    let waitForOpen: BatchPlan["waitForOpen"] = null;
    const gate = this.stockWindow(s);
    if (!ownerForced && !gate.open) {
      // An item bought through an alternative is a stock when the alternative is.
      const stocks = buying.filter((l) => this.store.getToken(s.chain, substitutes.get(l.token) ?? l.token)?.assetClass === "stock").map((l) => l.token);
      const opens = gate.nextCheckAt!;
      if (stocks.length === buying.length) {
        const reason = `US market closed: the basket holds stocks, buying resumes ${utcMinute(opens)} UTC${gate.note ? ` (${gate.note})` : ""}`;
        return this.because(s, reason, "market", { haveUsd: usd, at: opens.toISOString() });
      }
      if (stocks.length > 0) waitForOpen = { at: opens, tokens: new Set(stocks) };
    }

    // One swap per leg and spent asset (each within the limit by construction), and the refill's: reported with the batch.
    const keptParts = buying.flatMap((l) => (spentNow ?? []).filter((f) => short.has(sliceKey(l.token, f.asset))).map((f) => ({ l, f })));
    const feeEstimateUsd = spendFees ? legsFeeUsd(buying, spendFees, input.needs) - partsFeeUsd(keptParts, input.needs) + refillFeeUsd : null;

    const boughtUsd =
      (batchUsd ?? 0) * (buying.reduce((n, l) => n + l.shareBps, 0) / 10_000) - keptParts.reduce((n, p) => n + (p.l.shareBps / 10_000) * p.f.usd, 0);

    // Stablecoin inputs routed to the cash leg simply stay in the wallet: remember their value.
    const cashLeg = legs.find((l) => l.token === CASH);
    let cashKeptUsd = 0;
    if (cashLeg) {
      for (const [asset, amount] of pot) {
        if (!isStable(s.chain, asset)) continue;
        cashKeptUsd += (await this.prices.valueUsd(s.chain, asset, (amount * BigInt(cashLeg.shareBps)) / 10_000n).catch(() => null)) ?? 0;
      }
    }
    return {
      basketId: basket.id,
      basketItems: JSON.stringify(basket.items),
      totalUsd: batchUsd,
      feeEstimateUsd,
      minLegUsd: input.minLegUsd,
      legs,
      pot,
      credits,
      potUsd: spendFees ? new Map(spendFees.map((f) => [f.asset, f.usd])) : null,
      owed: owes ? input : spendFees ? "clear" : null,
      gasTopUp,
      cashKeptUsd,
      waitForOpen,
      setAside: setAside.map((a) => a.token),
      rentNative,
      rentWaits,
      held,
      reserved: new Map(),
      small,
      ...(minimums.size ? { minimums, short } : {}),
      substitutes: new Map([...substitutes].filter(([item]) => legs.some((l) => l.token === item))),
      // What the legs bought now may pay together: feePct of what they spend (held legs keep their money and their budget for later).
      ...(pooled && batchUsd !== null ? { feeBudgetUsd: Math.max(0, (feePct / 100) * boughtUsd - refillFeeUsd) } : {}),
    };
  }

  /**
   * The smallest leg of each token by the route its last quote showed (fees.ts legNeeds), for what a batch spends. Only where buys share
   * approvals.
   */
  private sharedApprovals(
    s: StrategyRow,
    items: readonly BasketItem[],
    substitutes: ReadonlyMap<string, string>,
    exclude: ReadonlySet<string>,
    ownerForced: boolean,
  ): (fees: AssetFee[] | null, feePct?: FeeLimit) => Pick<SplitInput, "needs"> {
    if (!this.sharesApprovals(s)) return () => ({});
    const last = this.store.lastSwapRoutes(s.id, s.walletId);
    const feeRatios = this.feeRatios(s);
    const pinned = s.dex === "auto" ? null : s.dex;
    const stocksWait = !ownerForced && !this.stockWindow(s).open;
    const routes = new Map<string, PlannedRoute>();
    for (const { token } of items) {
      const bought = substitutes.get(token) ?? token;
      const router = pinned ?? last.get(bought)?.router;
      if (!router || token === CASH) continue;
      // A leg that may buy nothing now, or only when the market opens, sends no approval for the others (nor gets one of theirs).
      const alone = exclude.has(token) || (stocksWait && this.store.getToken(s.chain, bought)?.assetClass === "stock");
      routes.set(token, { router: alone ? null : router, feeRatio: feeRatios.get(bought) ?? 1, ...this.seenRoute(s, router, last.get(bought)) });
    }
    return (fees, feePct = legFeePct(s)) => (fees && routes.size > 0 ? { needs: legNeeds(fees, feePct, s.minTradeUsd ?? 0, routes) } : {});
  }

  /** What a token's last quote spares its next leg: the send, when that buy was paid to the recipient, and a second approval. */
  private seenRoute(s: StrategyRow, router: string, last: SwapRoute | undefined): Pick<PlannedRoute, "direct" | "approvals"> {
    const approvals = this.chains.get(s.chain).approvalsThrough?.(router);
    return { ...(last?.delivery === "direct" && last.router === router ? { direct: true } : {}), ...(approvals !== undefined ? { approvals } : {}) };
  }

  /**
   * What a buy's fee is made of, for the legs that do without a part of it (legNeeds): the swap, the approval before it (and one
   * approval, where a route may need two), and the send of the output. Read after the whole fee, from the same reading of the fee
   * market: no request of their own.
   */
  private async feeParts(s: StrategyRow, asset: string, fee: bigint, share: (part: bigint) => number): Promise<Partial<AssetFee>> {
    const driver = this.chains.get(s.chain);
    const level = s.feeLevel as FeeLevel;
    const approves = asset !== NATIVE && driver.estimateApprovalFee !== undefined;
    const sent =
      plannedTransfers(s.destination) > 0 ? fee - (await buyFee(driver, level, asset, { vault: false, seen: this.store.seenSwapFees(s.id, s.walletId) })) : 0n;
    return {
      swapUsd: share(await driver.estimateSwapFee(level)),
      approvalUsd: approves ? share(await driver.estimateApprovalFee!(level)) : undefined,
      oneApprovalUsd: approves ? share(await driver.estimateApprovalFee!(level, 1)) : undefined,
      deliveryUsd: share(sent > 0n ? sent : 0n),
    };
  }

  /** Why a batch that got no leg waits. */
  private nothingFits(s: StrategyRow, { batchUsd, minLegUsd, needs }: SplitInput): string {
    if (batchUsd === null || minLegUsd === null) return "Nothing to buy";
    if (batchUsd < minLegUsd) {
      const reason = `Accumulating: ${usdText(batchUsd)} in the pot, below the ${usdText(s.minTradeUsd ?? 0)} minimum trade`;
      return this.because(s, reason, "size", { haveUsd: batchUsd, needUsd: s.minTradeUsd });
    }
    const needUsd = Math.min(...[...(needs?.values() ?? [])].map((n) => n.alone));
    if (!(batchUsd < needUsd) || needUsd === Number.POSITIVE_INFINITY) return "Nothing to buy";
    const reason = `Accumulating: ${usdText(batchUsd)} in the pot, the smallest buy within the ${legFeePct(s)}% fee limit is ${usdText(needUsd)} (the route costs more gas than a typical swap)`;
    return this.because(s, reason, "size", { haveUsd: batchUsd, needUsd, limitPct: legFeePct(s) });
  }

  /** Rent each leg's token needs before the wallet can hold it (0 when it can already); null when the chain has no such rent. */
  private async accountRent(s: StrategyRow, legs: Leg[], substitutes: Map<string, string>): Promise<Map<string, bigint> | null | string> {
    const driver = this.chains.get(s.chain);
    const wallet = this.store.getWallet(s.walletId);
    if (!driver.accountSetupCost || !wallet || wallet.keySource === "contract") return null;
    const out = new Map<string, bigint>();
    const boughtFor = (l: Leg) => substitutes.get(l.token) ?? l.token;
    const buys = legs.filter((l) => l.token !== CASH);
    try {
      for (const owner of this.rentPayees(s, wallet)) {
        const known = await driver.accountSetupCosts?.(owner, buys.map(boughtFor));
        for (const l of buys) {
          const cost = known?.get(boughtFor(l)) ?? (await driver.accountSetupCost(owner, boughtFor(l)));
          out.set(l.token, (out.get(l.token) ?? 0n) + cost);
        }
      }
    } catch (err) {
      return `Waiting for the RPC to tell which token accounts exist: ${errorMessage(err)}`;
    }
    return out;
  }

  /**
   * Whose token accounts the wallet's coin opens for a bought token: its own, and the recipient's where the strategy sends what it buys
   * on (a forward creates the account, direct delivery opens it before the swap). The recipient's deposit is spent like the wallet's
   * own, so the legs that fit and the refill count both; it is the recipient's, and not promised back.
   */
  private rentPayees(s: StrategyRow, wallet: WalletRow): string[] {
    const to = s.destination.mode === "forward" ? s.destination.address : null;
    return to && !sameAddress(s.chain, to, wallet.address) ? [wallet.address, to] : [wallet.address];
  }

  /** A token's rent for every account its buy opens; an account the node can't tell about counts nothing, as before. */
  private async rentOfToken(s: StrategyRow, wallet: WalletRow, token: string): Promise<bigint> {
    const driver = this.chains.get(s.chain);
    let cost = 0n;
    for (const owner of this.rentPayees(s, wallet)) cost += (await driver.accountSetupCost?.(owner, token).catch(() => 0n)) ?? 0n;
    return cost;
  }

  /**
   * Keeps the legs whose account rent fits what the wallet's coin can spare: its balance (plus a refill planned in the same batch),
   * less the floor the executor keeps for fees (a quarter of the reserve) and the fees of the batch's swaps. Legs are admitted by
   * share, largest first; one that doesn't fit is left out and the batch is split again without it (the token stays owed).
   */
  private async fitRent(
    s: StrategyRow,
    input: SplitInput,
    legs: Leg[],
    rent: Map<string, bigint>,
    pot: Map<string, bigint>,
    refillNative: bigint,
    keep = false,
    substitutes: Map<string, string> = new Map(),
  ): Promise<{ input: SplitInput; legs: Leg[]; rent: bigint; waits: string[] } | string> {
    const driver = this.chains.get(s.chain);
    const wallet = this.store.getWallet(s.walletId)!;
    const reserve = BigInt(this.store.getSettings().gasReserve[s.chain] ?? CHAINS[s.chain].defaultGasReserve);
    let native: bigint;
    let feePerLeg = 0n;
    try {
      native = await driver.getBalance(wallet.address, NATIVE);
      const transfers = plannedTransfers(s.destination);
      for (const asset of pot.keys()) feePerLeg += await buyFee(driver, s.feeLevel as FeeLevel, asset, { vault: false, transfers });
    } catch (err) {
      return `Waiting for the wallet's ${CHAINS[s.chain].nativeSymbol} balance to size account rent: ${errorMessage(err)}`;
    }
    const exclude = new Set(input.exclude ?? []);
    const waits: string[] = [];
    for (let round = 0; round <= input.items.length; round++) {
      // Legs held for their size open no account and pay no fee now.
      const buying = legs.filter((l) => !l.small);
      for (const l of buying) {
        if (l.token !== CASH && !rent.has(l.token)) {
          rent.set(l.token, await this.rentOfToken(s, wallet, substitutes.get(l.token) ?? l.token));
        }
      }
      const budget = native + refillNative - reserve / 4n - BigInt(buying.length) * feePerLeg;
      let used = 0n;
      const out: string[] = [];
      for (const l of [...buying].sort((a, b) => b.shareBps - a.shareBps)) {
        const cost = rent.get(l.token) ?? 0n;
        if (used + cost <= budget) used += cost;
        else out.push(l.token);
      }
      if (out.length === 0) return { input: exclude.size ? { ...input, exclude } : input, legs, rent: used, waits };
      const noRoom = () => {
        const coin = CHAINS[s.chain].nativeSymbol;
        const each = formatUnits([...rent.values()].find((v) => v > 0n) ?? 0n, CHAINS[s.chain].nativeDecimals, 6);
        return `Waiting for ${coin}: each token new to the wallet needs ~${each} ${coin} of account rent (a refundable deposit), more than the wallet can spare above its gas reserve`;
      };
      // Policy "keep": the legs stay as split; the ones that don't fit are held (their money stays in the pot for them).
      if (keep) return out.length === buying.length ? noRoom() : { input, legs, rent: used, waits: out };
      for (const t of out) {
        exclude.add(t);
        waits.push(t);
      }
      const next = splitBatch({ ...input, exclude });
      if (next.length === 0) return noRoom();
      legs = next;
    }
    return { input: { ...input, exclude }, legs, rent: 0n, waits };
  }

  /** The basket's tokens that are set aside right now, each with why and until when (asset health). */
  private setAside(s: StrategyRow, tokens: string[]): { token: string; text: string }[] {
    if (!this.health) return [];
    const out: { token: string; text: string }[] = [];
    for (const token of tokens) {
      const status = this.health.blockedFor(s.chain, token, s);
      if (!status) continue;
      const symbol = this.store.getToken(s.chain, token)?.symbol ?? token.slice(0, 6);
      out.push({ token, text: `${symbol}: ${status.reason ?? status.reasonCode ?? "unavailable"}, next check ${utcMinute(new Date(status.nextCheckAt))} UTC` });
    }
    return out;
  }

  /**
   * Network fee of one buy paid with each asset of the pot, USD (see buyFee), or why it can't be told: real money is never
   * planned without checking the fee limit.
   */
  private async assetFees(s: StrategyRow, usdByAsset: Map<string, number>): Promise<AssetFee[] | string> {
    const driver = this.chains.get(s.chain);
    const vault = this.store.getWallet(s.walletId)?.keySource === "contract";
    const level = s.feeLevel as FeeLevel;
    // What its swaps were built to pay lately: the executor's check counts the same (one rule, seen-fees.ts).
    const seen = this.store.seenSwapFees(s.id, s.walletId);
    const out: AssetFee[] = [];
    try {
      for (const [asset, usd] of usdByAsset) {
        // With the send of its output where the strategy forwards it (one rule with the executor's fee check, see plannedTransfers).
        const fee = await buyFee(driver, level, asset, { vault, transfers: plannedTransfers(s.destination), seen });
        const feeUsd = await this.prices.valueUsd(s.chain, NATIVE, fee);
        if (feeUsd === null) return `Waiting for a ${CHAINS[s.chain].nativeSymbol} price to check the fee limit`;
        const share = (part: bigint) => (fee === 0n ? 0 : (feeUsd * Number(part)) / Number(fee));
        out.push({ asset, usd, feeUsd, ...(this.sharesApprovals(s) ? await this.feeParts(s, asset, fee, share) : {}) });
      }
    } catch (err) {
      this.bus.logThrottled(`fee:${s.chain}`, 600_000, "warn", "scheduler.fee", `Fee estimate failed on ${CHAINS[s.chain].name}: ${errorMessage(err)}`);
      return `Waiting for a network fee estimate to check the fee limit: ${errorMessage(err)}`;
    }
    return out;
  }

  /**
   * The next batch as planFree splits it, for a preview: the fee minimum, the buys worth making, the shared budget and what each token is
   * owed. `pot`: what it spends per asset, USD; one too small for a single buy is counted at the size it waits for. Tokens that can't be
   * bought now are not looked at. A fee that can't be read leaves the owner's own minimum.
   */
  async splitAhead(s: StrategyRow, items: BasketItem[], holdingsUsd: Map<string, number> | null, pot: Map<string, number> | null, readFees: boolean) {
    const hold = holdsSmallLegs(s);
    const base: SplitInput = {
      items,
      catchUpBps: s.catchUpBps,
      holdingsUsd,
      batchUsd: pot ? [...pot.values()].reduce((a, b) => a + b, 0) : null,
      maxAssets: s.maxAssetsPerBuy,
      minLegUsd: s.minTradeUsd,
      ...(hold ? { hold: true } : {}),
    };
    const fees = pot && readFees ? await this.assetFees(s, pot) : null;
    if (!Array.isArray(fees) || !base.batchUsd) return { input: base, legs: splitBatch(base) };
    const ledger = s.catchUpBps === 0;
    const owedUsd = ledger ? readOwed(this.store, laneKey(s)) : null;
    const needsOf = this.legMinimums(s, this.sharedApprovals(s, items, new Map(), new Set(), false), ledger && s.maxAssetsPerBuy === "auto");
    const plan = (all: AssetFee[]) => {
      const legsWanted = Math.max(1, typeof s.maxAssetsPerBuy === "number" ? Math.min(items.length, s.maxAssetsPerBuy) : items.length);
      const floor = feeFloor(all, legFeePct(s), legsWanted);
      const spent = floor ? all.filter((f) => floor.spend.includes(f.asset)) : all;
      const batchUsd = spent.reduce((sum, f) => sum + f.usd, 0);
      const legFeeUsd = spent.reduce((sum, f) => sum + f.feeUsd, 0);
      const sharing = pooledFees(s) && legFeeUsd > 0;
      const input: SplitInput = {
        ...base,
        batchUsd,
        minLegUsd: Math.max(s.minTradeUsd ?? 0, legFloor(spent, legFeePct(s))) || null,
        ...needsOf(spent),
        owedUsd,
        ...(sharing && !hold ? { maxLegs: Math.max(1, Math.floor(((planFeePct(s) / 100) * batchUsd) / legFeeUsd + 1e-9)) } : {}),
      };
      const legs = splitBatch(input);
      return sharing && hold ? keepToBudget(input, legs, legFeeUsd, planFeePct(s)) : { input, legs };
    };
    const now = plan(fees);
    if (now.legs.some((l) => !l.small) || now.input.minLegUsd === null) return now;
    const shares = hold ? splitBatch({ ...base, owedUsd, minLegUsd: null }).map((l) => l.shareBps) : [10_000];
    const grow = ((now.input.minLegUsd * 10_000) / Math.max(1, ...shares) / base.batchUsd) * (1 + 1e-9);
    return grow > 1 ? plan(fees.map((f) => ({ ...f, usd: f.usd * grow }))) : now;
  }

  /** Why a pot no buy can be made of within the fee limit waits, with the numbers to act on. */
  private tooSmall(s: StrategyRow, fees: AssetFee[]): string {
    const feePct = planFeePct(s);
    const best = [...fees].sort((a, b) => b.usd / minBuyUsd(b.feeUsd, feePct) - a.usd / minBuyUsd(a.feeUsd, feePct))[0]!;
    const held = fees.length > 1 ? `the pot holds at most ${usdText(best.usd)} of one coin` : `${usdText(best.usd)} in the pot`;
    const needUsd = minBuyUsd(best.feeUsd, feePct);
    const reason = `Accumulating: ${held}, the smallest buy within the ${feePct}% fee limit is ${usdText(needUsd)} (network fee ~${usdText(best.feeUsd)} a buy)`;
    return this.because(s, reason, "size", { haveUsd: best.usd, needUsd, costUsd: best.feeUsd, costPct: (100 * best.feeUsd) / best.usd, limitPct: feePct });
  }

  /**
   * Value (USD) of what this strategy has bought so far, per token, tokens no longer in its baskets included: the catch-up
   * baseline. A position is the chain and the token address, so taking a token out and adding it back continues it.
   */
  async holdingsUsd(s: StrategyRow): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const [token, h] of this.store.acquiredByToken(s.id, s.lane ? s.chain : undefined)) {
      const v = await this.prices.worthUsd(s.chain, token, h.acquired).catch(() => null);
      const key = normalizeAsset(s.chain, token);
      out.set(key, (out.get(key) ?? 0) + (v ?? h.investedUsd)); // no price: fall back to cost basis
    }
    // The stablecoin share is the strategy's, kept on whichever wallet a deposit landed (keepCash): no lane's batch is split against it.
    if (!s.lane) out.set(CASH, this.store.cashHeldUsd(s.id));
    // Stock legs planned and waiting for the US market to open are money already given to their token. Left out, every batch while
    // the market is closed would find the stock as far below its weight as before and send it the same deficit again. Only those:
    // a buy planned to run at once is held a moment later, and is read from the confirmed buys like before.
    for (const e of this.store.executionsByStatus(["pending", "quoted", "simulated"])) {
      if (e.strategyId !== s.id || e.notBefore === null || e.assetOut === null || (s.lane && e.chain !== s.chain)) continue;
      const v = await this.prices.valueUsd(s.chain, e.assetIn, BigInt(e.amountIn)).catch(() => null);
      out.set(e.assetOut, (out.get(e.assetOut) ?? 0) + (v ?? 0));
    }
    return out;
  }

  /**
   * Fits a batch to the coin its wallet will have: the refill comes out of the batch first, and its own swap counts against the batch's
   * fee limit. The legs are planned again from what is left, each still at the floor, with the refill's fee taken from the batch's fee
   * budget and no more legs than the coin pays for. A refill is never bought for a batch that buys nothing, and is sized again when
   * fewer legs fit than it was asked for. Without a refill the batch plans the legs its coin pays for; the others stay owed or kept.
   * Null: the batch stays as it is; a string: why no leg can be signed.
   */
  private async fitCoin(
    s: StrategyRow,
    c: {
      input: SplitInput;
      legs: Leg[];
      pot: Map<string, bigint>;
      spendFees: AssetFee[];
      batchUsd: number;
      rent: bigint;
      replan: (next: SplitInput, spent: AssetFee[]) => VenueHeld;
      needsOf: (fees: AssetFee[] | null) => Partial<SplitInput>;
    },
  ): Promise<CoinFit | string | null> {
    const buying = (all: Leg[]) => all.filter((l) => !l.small).length;
    // Under the executor's floor nothing is limited here: such a wallet is told to send coin (fee-coin.ts), as before.
    const paysFor = (b: CoinBudget | null, coin: bigint) => (!b || coin < b.floor ? Number.POSITIVE_INFINITY : legsCoinPaysFor(coin, b));
    let wanted = buying(c.legs);
    let budget: CoinBudget | null = null;
    let fit: CoinFit | null = null;
    for (let pass = 0; pass < 2; pass++) {
      const coin = await this.coinFor(s, c.pot, wanted, c.spendFees, c.rent);
      const refill = coin.refill;
      budget = coin.budget;
      fit = null;
      if (!refill) break;
      const short = this.refillFallsShort(s, budget, refill);
      if (short) return short;
      const rest = c.spendFees.map((f) => (f.asset === refill.asset ? { ...f, usd: f.usd - refill.usd } : f));
      const most = this.legsAfterRefill(s, c, budget, refill);
      if (!rest.every((f) => f.usd > 0) || most < 1) break;
      const input: SplitInput = {
        ...c.input,
        batchUsd: c.batchUsd - refill.usd,
        minLegUsd: Math.max(s.minTradeUsd ?? 0, legFloor(rest, legFeePct(s))) || null,
        ...c.needsOf(rest),
        ...(Number.isFinite(most) ? { maxLegs: most } : {}),
      };
      const again = c.replan(input, rest);
      const now = buying(again.legs);
      if (now === 0) break;
      const gasTopUp = { asset: refill.asset, amount: refill.amount, coinOut: refill.nativeOut };
      fit = { input, spentNow: rest, ...again, gasTopUp, refillFeeUsd: refill.feeUsd, refillNative: refill.nativeOut };
      if (now >= wanted) break;
      wanted = now;
    }
    if (fit || !budget) return fit;
    const most = paysFor(budget, budget.native);
    if (most >= buying(c.legs)) return null;
    if (most < 1) return this.noCoinToSign(s, budget);
    const input: SplitInput = { ...c.input, maxLegs: Math.min(most, c.input.maxLegs ?? most) };
    const again = c.replan(input, c.spendFees);
    return buying(again.legs) === 0 ? null : { input, spentNow: c.spendFees, ...again, gasTopUp: null, refillFeeUsd: 0, refillNative: 0n };
  }

  /** The most legs a batch buys after its refill: what the fee budget less the refill's fee, the coin it will have, and the cap on legs allow. */
  private legsAfterRefill(
    s: StrategyRow,
    c: { input: SplitInput; legs: Leg[]; spendFees: AssetFee[]; batchUsd: number },
    budget: CoinBudget | null,
    refill: GasRefill,
  ): number {
    const legFeeUsd = c.spendFees.reduce((sum, f) => sum + f.feeUsd, 0);
    const feeBudgetUsd = (planFeePct(s) / 100) * c.batchUsd - refill.feeUsd;
    const buying = c.legs.filter((l) => !l.small);
    const byFees = legFeeUsd > 0 ? legsWithin(feeBudgetUsd, c.spendFees, c.input, buying) : Number.POSITIVE_INFINITY;
    const byCoin = budget ? legsCoinPaysFor(budget.native + refill.nativeOut - budget.refillFee, budget) : Number.POSITIVE_INFINITY;
    return Math.min(byFees, byCoin, c.input.maxLegs ?? Number.POSITIVE_INFINITY);
  }

  /**
   * A refill that leaves the wallet under what a buy must find before it starts helps no buy: neither it nor the legs are planned, and
   * the pot says what it waits for. (The share of the pot a refill may take is fixed, GAS_MAX_SHARE_BPS: a larger pot refills further.)
   */
  private refillFallsShort(s: StrategyRow, b: CoinBudget | null, refill: GasRefill): string | null {
    if (!b) return null;
    const after = b.native + refill.nativeOut - b.refillFee;
    if (after >= b.floor) return null;
    const coin = CHAINS[s.chain].nativeSymbol;
    const text = (v: bigint) => formatUnits(v, CHAINS[s.chain].nativeDecimals, 6);
    return `Waiting for ${coin} for network fees: a buy starts with ${text(b.floor)} ${coin} on the wallet, it holds ${text(b.native)}, and a refill may take ${Number(GAS_MAX_SHARE_BPS) / 100}% of the pot, which brings ${text(refill.nativeOut)}. Send ${text(b.floor - b.native)} ${coin} or more to the wallet, or lower the gas reserve`;
  }

  /** Why a wallet above the floor for a buy still signs none: a node wants more held than the transaction pays (ChainDriver.signingRoom). */
  private noCoinToSign(s: StrategyRow, b: CoinBudget): string {
    const coin = CHAINS[s.chain].nativeSymbol;
    const text = (v: bigint) => formatUnits(v, CHAINS[s.chain].nativeDecimals, 6);
    const settings = this.store.getSettings();
    const ceiling = (feeReserve(this.store, s.chain) * BigInt(Math.round(settings.gasTopUp.refillMultiple * 100))) / 100n;
    const limit = settings.gasTopUp.enabled ? `the refill setting allows ${text(ceiling)}` : "refills are off";
    return `Waiting for ${coin}: one buy must find ${text(b.perLeg + b.room)} ${coin} on the wallet when it is signed at this network fee; it will have ${text(b.native)}, and ${limit}`;
  }

  /**
   * What a batch of `legs` buys may count on of its wallet's coin, and the refill it needs: carved out of the batch's largest token when
   * the wallet is below its gas reserve, or holds less than the batch's own swaps will spend before the last of them may start (a buy
   * starts only with a quarter of the reserve left, and its transaction must find its signing room). Below the reserve it is sized back
   * to the reserve plus what the batch's buys and the refill's own swap and approval will spend; at or above it, only for what they
   * spend. Never past reserve × refillMultiple and never more than GAS_MAX_SHARE_BPS of that token. Refills and buys of this wallet that
   * are not over yet count as done (coinInFlight). Vault wallets get none: their operator pays the gas.
   */
  private async coinFor(
    s: StrategyRow,
    pot: Map<string, bigint>,
    legs: number,
    fees: AssetFee[],
    rent = 0n,
  ): Promise<{ refill: GasRefill | null; budget: CoinBudget | null }> {
    const none = { refill: null, budget: null };
    const settings = this.store.getSettings();
    // By value: base units of coins with different decimals say nothing of each other ($7 of an 18-decimal coin outnumbers $1000 of USDC).
    const usdOf = (asset: string) => fees.find((f) => f.asset === asset)?.usd ?? 0;
    const tokenAssets = [...pot.entries()].filter(([a]) => a !== NATIVE).sort((a, b) => usdOf(b[0]) - usdOf(a[0]) || (a[1] > b[1] ? -1 : 1));
    const largest = tokenAssets[0];
    if (!largest) return none; // native pots pay their own gas
    const wallet = this.store.getWallet(s.walletId)!;
    if (wallet.keySource === "contract") return none;
    const driver = this.chains.get(s.chain);
    const reserve = feeReserve(this.store, s.chain);
    const held = await driver.getBalance(wallet.address, NATIVE);
    // Coin that was bought, kept here or still to be sent on, is not for fees: they are refilled before they eat it. A gap wider than
    // the reserve is not fees (the owner moved the coin out): then only the reserve is looked after.
    const bought = boughtCoinHeld(this.store, wallet.id) + coinOwed(this.store, wallet.id);
    const kept = held >= bought ? bought : 0n;
    const floor = reserve + kept;
    let budget: CoinBudget;
    // What the wallet holds once the refills on their way land, before any buy pays a fee: the ceiling is held on this.
    let standing = held;
    try {
      const level = s.feeLevel as FeeLevel;
      const transfers = plannedTransfers(s.destination);
      const flight = await coinInFlight(this.store, driver, wallet.id);
      const native = held + flight.coming > flight.going ? held + flight.coming - flight.going : 0n;
      standing = held + flight.coming;
      let perLeg = 0n;
      for (const asset of pot.keys()) perLeg += await buyFee(driver, level, asset, { vault: false, transfers });
      const room = (await driver.signingRoom?.(await driver.estimateSwapFee(level), level)) ?? 0n;
      budget = { native, floor: reserve / 4n, perLeg, refillFee: await buyFee(driver, level, largest[0], { vault: false }), room };
    } catch {
      return none;
    }
    const native = budget.native;
    const spent = budget.refillFee + BigInt(legs) * budget.perLeg;
    // What the batch needs to hold, the refill's own fee included.
    const need = budget.floor + kept + spent + rent + budget.room;
    if (!settings.gasTopUp.enabled || (native >= floor && native >= need - budget.refillFee)) return { refill: null, budget };
    const ceiling = (reserve * BigInt(Math.round(settings.gasTopUp.refillMultiple * 100))) / 100n + kept;
    const restored = floor + spent + rent;
    const wanted = native >= floor || need > restored ? need : restored;
    // Never past the ceiling on the wallet itself, whatever open buys are still to spend (a wallet two strategies share).
    const upTo = ceiling > standing ? ceiling - standing : 0n;
    const out = wanted - native < upTo ? wanted - native : upTo;
    if (out <= 0n) return { refill: null, budget };
    const needUsd = await this.prices.valueUsd(s.chain, NATIVE, out);
    if (needUsd === null) return { refill: null, budget };
    const amount = await this.prices.amountForUsd(s.chain, largest[0], needUsd);
    if (amount === null || amount <= 0n) return { refill: null, budget };
    const cap = (largest[1] * GAS_MAX_SHARE_BPS) / 10_000n;
    const capped = amount > cap ? cap : amount;
    if (capped <= 0n) return { refill: null, budget };
    const usd = await this.prices.valueUsd(s.chain, largest[0], capped);
    const feeUsd = fees.find((f) => f.asset === largest[0])?.feeUsd;
    // What the capped refill brings in, in the coin: no more than asked for, scaled down with the cap.
    const nativeOut = (out * capped) / amount;
    return { refill: usd === null || feeUsd === undefined ? null : { asset: largest[0], amount: capped, usd, feeUsd, nativeOut }, budget };
  }

  /**
   * A one-time run's plan: the batch the strategy's rules make of `credit` alone (money of the wallet not yet in the pot), as a run
   * forced now (schedule and minimum batch skipped; fee limit, set-aside tokens and, unless the owner forced it, the US session kept).
   */
  async planRun(strategy: StrategyRow, credit: CreditRow, ownerForced: boolean): Promise<BatchPlan | string> {
    const s = this.primaryLane(strategy);
    return this.plan(s, await this.potOf(s, [credit], false), true, ownerForced);
  }

  /** Commits a one-time run's plan as one batch; its buys carry the run's id (they run even while the strategy is off). */
  commitRun(strategy: StrategyRow, plan: BatchPlan, runId: string, ownerForced: boolean, mode: "paper" | "live"): { batchId: string; ids: string[] } {
    return this.commitBatch(this.primaryLane(strategy), false, plan, ownerForced, { id: runId, mode });
  }

  private commit(s: StrategyRow, group: PotGroup, plan: BatchPlan, forced: boolean): string[] {
    return this.commitBatch(s, group.simulated, plan, forced, null).ids;
  }

  private commitBatch(
    s: StrategyRow,
    simulated: boolean,
    plan: BatchPlan,
    forced: boolean,
    run: { id: string; mode: "paper" | "live" } | null,
    /** Started by an API key: what each swap counts toward the limit for buying by keys. */
    keyBuy: ((asset: string, amount: bigint) => KeyBuy) | null = null,
  ): { batchId: string; ids: string[] } {
    const group = { simulated };
    const batchId = randomUUID();
    const ids: string[] = [];
    const strategyFields = {
      chain: s.chain,
      walletId: s.walletId,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      batchId,
      toAddress: s.destination.mode === "forward" ? s.destination.address : null,
    };
    this.store.transaction(() => {
      // An edit of the basket can land while the plan waits for prices and fees. Buys planned from the old basket would then
      // include a token that was just taken out (and slip past the cleanup of unsigned buys), so the plan starts over.
      // Any basket of a rotation counts: money kept for a token of another one than today's is spent too.
      if (configFingerprint(this.store, s) !== plan.configuration) throw new Error("Basket changed while planning; will retry");
      // The same for the strategy's own configuration: a batch is never written down for settings that no longer hold. A lane is
      // compared as the lane it is: the strategy's stored row is not what the lane's plan was made on.
      const current = refreshLane(this.store, s);
      if (!current || configFingerprint(this.store, current) !== configFingerprint(this.store, s))
        throw new Error("Strategy changed while planning; will retry");
      const reservedCredits = [...plan.reserved.values()].flat();
      const spent = [...plan.credits, ...reservedCredits];
      // A credit the plan spends only a part of (planSpendable): the rest is a credit of this batch's, still the same money's.
      const open = new Map(this.potCredits(s).map((c) => [c.id, c]));
      for (const c of spent) {
        const whole = open.get(c.id);
        // Kept for another token, or let go, since the plan was made.
        if (whole && whole.reservedFor !== c.reservedFor) throw new Error("Pot changed while planning; will retry");
        const rest = whole ? BigInt(whole.amount) - BigInt(c.amount) : 0n;
        if (rest <= 0n) continue;
        this.store.addCredit({
          strategyId: s.id,
          walletId: s.walletId,
          depositId: null,
          asset: c.asset,
          amount: rest.toString(),
          note: "Left in the pot: within the wallet's gas reserve",
          simulated: group.simulated,
          reservedFor: c.reservedFor,
          sourceBatchId: batchId,
        });
      }
      const taken = this.store.consumeCredits(
        spent.map((c) => c.id),
        batchId,
      );
      if (taken !== spent.length) throw new Error("Pot changed while planning; will retry");
      // Read and written inside the transaction: a buy sent back to the pot meanwhile has added to it (oweReturned).
      // Per lane: another lane's debts are not this plan's to clear.
      if (plan.owed === "clear") writeOwed(this.store, laneKey(s), new Map());
      else if (plan.owed) writeOwed(this.store, laneKey(s), owedAfter(plan.owed, plan.legs, readOwed(this.store, laneKey(s))));
      const pot = new Map(plan.pot);
      const boughtAs = (token: string) => plan.substitutes?.get(token) ?? token;
      if (plan.gasTopUp) pot.set(plan.gasTopUp.asset, pot.get(plan.gasTopUp.asset)! - plan.gasTopUp.amount);
      // What a part of an asset was worth when planned: a buy that goes back to the pot is owed that much (oweReturned).
      const plannedUsd = (asset: string, part: bigint) => {
        const usd = plan.potUsd?.get(asset);
        const all = plan.pot.get(asset);
        return usd === undefined || !all ? null : (usd * Number(part)) / Number(all);
      };
      this.store.insertBatch({
        id: batchId,
        strategyId: s.id,
        basketId: plan.basketId,
        totalUsd: plan.totalUsd,
        plan: {
          // A leg bought as an alternative is recorded as the token actually bought, with the basket item it stands for.
          legs: plan.legs.map((l) => (plan.substitutes?.has(l.token) ? { ...l, token: plan.substitutes.get(l.token)!, basketToken: l.token } : l)),
          feeEstimateUsd: plan.feeEstimateUsd,
          simulated: group.simulated,
          cashKeptUsd: group.simulated ? 0 : plan.cashKeptUsd,
          gasTopUp: plan.gasTopUp?.amount.toString() ?? null,
          pot: Object.fromEntries([...pot].map(([a, v]) => [a, v.toString()])),
          ...(plan.held.length ? { held: plan.held } : {}),
          ...(reservedCredits.length ? { reservedSpent: reservedCredits.map((c) => ({ token: c.reservedFor, asset: c.asset, amount: c.amount })) } : {}),
          configFingerprint: configFingerprint(this.store, s),
          allocationFingerprint: allocationFingerprint(this.store, s),
          // What was gathered for such an order stays the token's while its buy is unsigned, too.
          venueHolds: venueHoldsOf(this.store, s, [
            ...(plan.minimums?.keys() ?? []),
            ...[...plan.reserved.keys()].filter((t) => this.venueNeed(s, t) !== null),
          ]),
          // The chain of a lane other than the strategy's own: its interval runs apart from the primary lane's.
          ...(isRemoteLane(s) ? { lane: s.chain } : {}),
        },
      });
      if (plan.gasTopUp) {
        const e = this.store.insertExecution({
          ...strategyFields,
          toAddress: null,
          kind: "gas_topup",
          mode: "paper",
          status: "pending",
          assetIn: plan.gasTopUp.asset,
          assetOut: NATIVE,
          amountIn: plan.gasTopUp.amount.toString(),
          params: refillParams(s, plan.gasTopUp, keyBuy),
        });
        if (e) ids.push(e.id);
      }
      type Buy = { leg: Leg; amount: bigint; cashIn: bigint };
      const buysByAsset = new Map<string, Map<string, Buy>>();
      const kept = new Map<string, bigint>(); // sliceKey → amount reserved for the token
      for (const [asset, amount] of pot) {
        const parts = splitAmount(amount, plan.legs);
        // One trade per (input, output): the unique index executions_batch_leg allows no more, and would drop a second one
        // silently while its credits stay consumed. The "keep in stablecoins" leg converts into the chain's default stablecoin,
        // which a basket leg can buy as well; their money is merged into the basket leg's trade.
        const buys = new Map<string, Buy>();
        buysByAsset.set(asset, buys);
        plan.legs.forEach((leg, i) => {
          const part = parts[i]!;
          if (part <= 0n) return;
          if (staysKept(plan, leg.token, asset)) {
            const k = sliceKey(leg.token, asset);
            kept.set(k, (kept.get(k) ?? 0n) + part);
            return;
          }
          let assetOut = boughtAs(leg.token);
          if (leg.token === CASH) {
            // "Keep in stablecoins": a stablecoin input simply stays where it is; anything else is
            // converted to the chain's default stablecoin (no stablecoin known, e.g. testnets: keep as is).
            const stable = STABLECOINS[s.chain]?.[0];
            if (!stable || isStable(s.chain, asset)) return;
            assetOut = stable;
          }
          const same = buys.get(assetOut);
          const cashIn = (leg.token === CASH ? part : 0n) + (same?.cashIn ?? 0n);
          buys.set(assetOut, { leg: same && leg.token === CASH ? same.leg : leg, amount: part + (same?.amount ?? 0n), cashIn });
        });
      }
      // Money an earlier batch kept for a token: spent on that token's buy of the same input, in this batch.
      for (const [token, credits] of plan.reserved) {
        const leg = plan.legs.find((l) => l.token === token)!;
        for (const c of credits) {
          const buys = buysByAsset.get(c.asset) ?? new Map<string, Buy>();
          buysByAsset.set(c.asset, buys);
          const same = buys.get(boughtAs(token));
          buys.set(boughtAs(token), { leg: same?.leg ?? leg, amount: (same?.amount ?? 0n) + BigInt(c.amount), cashIn: same?.cashIn ?? 0n });
        }
      }
      // The share of a token held back stays in the pot, reserved for it: a credit of this batch's, never a deposit.
      for (const [k, amount] of kept) {
        const [token, asset] = k.split("\u0000") as [string, string];
        const symbol = this.store.getToken(s.chain, token)?.symbol ?? token.slice(0, 6);
        this.store.addCredit({
          strategyId: s.id,
          walletId: s.walletId,
          depositId: null,
          asset,
          amount: amount.toString(),
          note: plan.minimums?.has(token)
            ? `Kept for ${symbol}: its share is below the ${usdText(plan.minimums.get(token)!.needUsd)} its venue's smallest order needs`
            : plan.small?.includes(token)
              ? `Kept for ${symbol}: its share is below the smallest buy worth its network fee`
              : `Kept for ${symbol}: it can't be bought right now`,
          simulated: group.simulated,
          reservedFor: token,
          sourceBatchId: batchId,
        });
      }
      // A shared fee budget is split equally over the batch's swaps, each capped at the per-buy limit of what it spends.
      const swaps = [...buysByAsset.values()].reduce((n, b) => n + b.size, 0);
      const legPct = legFeePct(s);
      const allowanceOf = (usd: number | null): number | null =>
        plan.feeBudgetUsd === undefined || usd === null || swaps === 0 ? null : Math.min(plan.feeBudgetUsd / swaps, (legPct / 100) * usd);
      for (const [asset, buys] of buysByAsset) {
        for (const [assetOut, buy] of buys) {
          const merged = buy.leg.token !== CASH && buy.cashIn > 0n;
          const opens = plan.waitForOpen?.tokens.has(buy.leg.token) ? plan.waitForOpen.at : null;
          const usd = plannedUsd(asset, buy.amount);
          const e = this.store.insertExecution({
            ...strategyFields,
            kind: "auto_buy",
            mode: "paper",
            status: "pending",
            assetIn: asset,
            assetOut,
            amountIn: buy.amount.toString(),
            params: {
              simulated: group.simulated,
              feeLevel: s.feeLevel,
              targetWeightBps: buy.leg.targetWeightBps,
              currentWeightBps: buy.leg.currentWeightBps,
              cash: buy.leg.token === CASH,
              ...(merged ? { cashMergedIn: buy.cashIn.toString() } : {}),
              // What the pot handed it: what settles against it (settlement.ts).
              potAmountIn: buy.amount.toString(),
              // The leg as the basket names it and what it was worth: owed again if it goes back to the pot.
              legToken: buy.leg.token,
              // Logical baskets: the item this buy stands for when what was bought is one of its alternatives.
              ...(buy.leg.token !== CASH && assetOut !== buy.leg.token ? { basketToken: buy.leg.token } : {}),
              ...(usd !== null ? { plannedUsd: usd } : {}),
              // Its share of the batch's fee budget (portfolio, hybrid): what the executor lets its network fees be, USD.
              ...(allowanceOf(usd) !== null ? { feeAllowanceUsd: allowanceOf(usd)! } : {}),
              // The owner's delivery policy as it is now, copied like to_address: a later edit of the strategy never changes a buy already planned.
              ...(strategyFields.toAddress ? { delivery: s.destination.mode === "forward" ? (s.destination.delivery ?? "forward") : "forward" } : {}),
              // A one-time run the owner (or an agent) confirmed: its buys go ahead while the strategy itself is off.
              // …in the mode it was confirmed for: a run confirmed on paper never trades live after a switch, and the reverse.
              ...(run ? { runId: run.id, runMode: run.mode } : {}),
              ...(keyBuy ? { apiBuy: keyBuy(asset, buy.amount) } : {}),
              // Run now: the owner's explicit choice, which the executor's market-hours check leaves alone (as the planner did).
              ...(forced ? { forced: true } : {}),
            },
            // A stock leg waiting for the session; the daily caps count it on the day it can run.
            ...(opens ? { notBefore: opens.toISOString(), nextAttemptAt: opens.getTime(), error: stockLegWaits(opens) } : {}),
          });
          if (!e) throw new Error(`Batch leg ${asset} → ${assetOut} already exists; refusing to drop it while the pot is spent`);
          ids.push(e.id);
        }
      }
    });
    for (const id of ids) this.bus.publish({ type: "execution", execution: publicExecution(this.store.getExecution(id)!) });
    const basket = this.store.getBasket(plan.basketId);
    const waiting = plan.waitForOpen
      ? `; ${plan.waitForOpen.tokens.size} stock leg${plan.waitForOpen.tokens.size > 1 ? "s wait" : " waits"} for the US market to open (${utcMinute(plan.waitForOpen.at)} UTC)`
      : "";
    const coin = CHAINS[s.chain].nativeSymbol;
    const rentNote = plan.rentWaits.length
      ? `; ${plan.rentWaits.length} token${plan.rentWaits.length > 1 ? "s wait" : " waits"} for ${coin} to open ${plan.rentWaits.length > 1 ? "their accounts" : "its account"}`
      : "";
    const setAsideNote = plan.setAside.length ? `; ${plan.setAside.length} set aside` : "";
    this.bus.log(
      "info",
      "scheduler.batch",
      `${s.name}: batch ${plan.totalUsd !== null ? `$${plan.totalUsd.toFixed(2)} ` : ""}→ ${basket?.name ?? "basket"} (${plan.legs.length} token${plan.legs.length > 1 ? "s" : ""}${waiting}${rentNote}${setAsideNote})${group.simulated ? " [simulated]" : ""}`,
      {
        strategyId: s.id,
        batchId,
        legs: plan.legs.map((l) => l.token),
      },
    );
    if (ids.length > 0) this.onPlanned();
    return { batchId, ids };
  }
}

/** One token's part of one coin of the pot. */
const sliceKey = (token: string, asset: string) => `${token}\u0000${asset}`;

/** Whether a leg's part in one coin stays in the pot for its token instead of buying it. */
const staysKept = (plan: Pick<BatchPlan, "held" | "short">, token: string, asset: string): boolean =>
  plan.held.includes(token) || plan.short?.has(sliceKey(token, asset)) === true;

/**
 * The buys a plan makes, per input asset and token, the way commit() makes them (before the "keep in stablecoins" merge): each
 * leg's part of the pot (after a gas refill), plus what was reserved for its token. `kept`: the part stays in the pot for the
 * token (a held leg) instead of buying it. `token` is what is bought (an alternative, in a logical basket, while the item's own
 * token is set aside); `item` is the basket item it belongs to.
 */
export function batchBuys(plan: BatchPlan): { assetIn: string; token: string; item: string; amount: bigint; leg: Leg; kept: boolean }[] {
  const out: { assetIn: string; token: string; item: string; amount: bigint; leg: Leg; kept: boolean }[] = [];
  const boughtAs = (token: string) => plan.substitutes?.get(token) ?? token;
  for (const [asset, total] of plan.pot) {
    const amount = plan.gasTopUp?.asset === asset ? total - plan.gasTopUp.amount : total;
    const parts = splitAmount(amount, plan.legs);
    plan.legs.forEach((leg, i) => {
      if (parts[i]! > 0n)
        out.push({ assetIn: asset, token: boughtAs(leg.token), item: leg.token, amount: parts[i]!, leg, kept: staysKept(plan, leg.token, asset) });
    });
  }
  for (const [token, credits] of plan.reserved) {
    const leg = plan.legs.find((l) => l.token === token)!;
    for (const c of credits) {
      const same = out.find((b) => b.assetIn === c.asset && b.item === token && !b.kept);
      if (same) same.amount += BigInt(c.amount);
      else out.push({ assetIn: c.asset, token: boughtAs(token), item: token, amount: BigInt(c.amount), leg, kept: false });
    }
  }
  return out;
}

function safeActive(s: StrategyRow, now: Date) {
  try {
    return activeBasket(s.allocation, now);
  } catch {
    return null;
  }
}
