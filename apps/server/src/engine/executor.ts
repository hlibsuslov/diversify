import { CHAINS, formatUnits, liquidityCapUsd, NATIVE, type ChainKey, type ExecutionStatus, type SwapFailure } from "@diversify/shared";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { withWaitMeter } from "../lib/wait-meter.ts";
import { walletTurn } from "../lib/wallet-turn.ts";
import { receivedAsset, WSOL_MINT } from "../chains/solana/balances.ts";
import { JupiterError } from "../chains/solana/jupiter.ts";
import { normalizeError } from "../lib/errors.ts";
import type { Config } from "../config.ts";
import { errorMessage, type ChainRegistry } from "../chains/registry.ts";
import {
  CoinShort,
  DirectUnsupportedError,
  type ChainDriver,
  type DeliveryMode,
  type FeeLevel,
  type PreparedTx,
  type SignOptions,
  type SwapBuildOptions,
  type SimulationResult,
  type SwapQuote,
  type SwapQuoteRequest,
  type VaultSupport,
} from "../chains/types.ts";
import {
  marketRetryOf,
  publicExecution,
  swapRouteOf,
  type ExecutionPatch,
  type ExecutionRow,
  type Store,
  type SwapRoute,
  type TxRecord,
  type WalletRow,
} from "../db/store.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { VaultLockedError, walletAad, type Vault } from "../vault/vault.ts";
import type { EventBus } from "../db/events.ts";
import { inAddressBook, isAllowedTransferDestination } from "./address-book.ts";
import { buildDirectRoute, V3_DEXES } from "./direct-route.ts";
import { chooseDelivery, plannedTransfers, sameAddress, shortAddress, type DeliveryChoice } from "./delivery.ts";
import { coinText } from "./coin-text.ts";
import { conversionFor, creditConversion } from "./conversion.ts";
import { beatsBy, venueOf } from "../chains/venue.ts";
import { SwapSimulationError, type ProgramFailure } from "../chains/solana/program-error.ts";
import { clearNoGas, warnNoGas } from "./gas-warning.ts";
import { refillsItself } from "./fee-coin.ts";
import { legFeePct } from "./execution-mode.ts";
import { AssetHealth } from "./asset-health.ts";
import { checkFee, checkQuote, OFF_CHAIN_EVM_VENUES, type Hold, type Verdict } from "./buy-checks.ts";
import { backoffMs, classifyFailure } from "./failure.ts";
import { isPotFunded, movesMoney, potAmount, settleUnspent } from "./settlement.ts";
import { neverLanded } from "./landing.ts";
import { NORMAL_AGE_MS } from "./stuck.ts";
import { unrecordedRests } from "./undelivered.ts";
import { coinClaimedByOthers, walletClaims } from "./wallet-claims.ts";
import { owedBy, waitsForReserve } from "./coin-owed.ts";
import { isClosed, releaseClosedPot } from "./lifecycle.ts";
import { elasticCoin, feesLeft } from "./send-group.ts";
import { committedFeeOf, committedOf, feeReserveOfRow } from "./withdrawals.ts";
import { Loop, loopFailed, oldestOf, type Pulse } from "./loop.ts";
import { StepClock, type TimedPhase } from "./step-timing.ts";
import { closableNow, supportsClosingAccounts } from "./token-accounts.ts";
import { autoKeeper, isAutoClose, RECLAIM_EVERY_MS, RECLAIM_MIN_RENT_TO_FEE, worthClosing } from "./rent-reclaim.ts";
import { applyLimits } from "./limits.ts";
import { buyFee, plannedFeeRatio } from "./fees.ts";
import { markSliceBought } from "./liquidity-pace.ts";
import { avoidedVenues, avoidVenues, nextStep, retryDelayMs, retryWindowMs, smallerSliceUsd, type RetryStep } from "./swap-retry.ts";
import { lastTradability } from "./tradability.ts";
import { stockLegWaits } from "./market-hours.ts";
import { stockWindow } from "./pricing-policy.ts";
import type { StrategyRow } from "../db/store.ts";
import { cooldownKey } from "./lanes.ts";
import { SUPERSEDED, isStaleBuy, retiredMoneyIsFree } from "./replan.ts";
import { cancelRevokedSend, sendKeyEnded, startedByKey } from "./key-sends.ts";
import type { PriceService } from "./prices.ts";
import { cutUnderMinimum, venueMinimum } from "./venue-minimum.ts";
import { isOwnersSend, nextSteps, type SharedWork, type WalletStep } from "./wallet-work.ts";

/**
 * What each transfer of a shared transaction paid of its fee: the rent of the account opened for it, and an even part of the rest; the first of
 * the plan (`places`: where each stands in it) carries the remainder. They sum to the fee.
 */
function feeParts(status: { fee: bigint | null; rents?: readonly bigint[] }, places: readonly number[], of: number): bigint[] {
  const { fee, rents = [] } = status;
  const rent = rents.reduce((a, b) => a + b, 0n);
  const [own, even] = rent <= (fee ?? 0n) ? [rents, (fee ?? 0n) - rent] : [[], fee ?? 0n];
  return places.map((place, i) => (own[i] ?? 0n) + even / BigInt(of) + (place === 0 ? even % BigInt(of) : 0n));
}

/** The chain's coin on the wallet doesn't pay for sending it. */
function underFee(chain: ChainKey, balance: bigint, reserve: bigint): PermanentError {
  const { nativeDecimals, nativeSymbol } = CHAINS[chain];
  const coin = (v: bigint) => `${formatUnits(v, nativeDecimals, nativeDecimals)} ${nativeSymbol}`;
  return new PermanentError(`The wallet holds ${coin(balance)}, not enough for this transfer's network fee (${coin(reserve)}); nothing was sent`);
}

/** Policy outcome: the trade is deliberately not made (limits, price impact, liquidity). */
export class SkipError extends Error {}
/** Will not succeed by retrying (bad config, revert in simulation, watch-only wallet). `code` names an asset-level cause, if any. */
export class PermanentError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}
export type { Hold } from "./buy-checks.ts";
/** The buy is not made now and its money goes back to the pot, together with its final status (see Executor.finish). */
export class DeferError extends SkipError {
  readonly reason: string;
  readonly hold: Hold;
  constructor(reason: string, hold: Hold) {
    super(`Deferred: ${reason}; returned to the pot`);
    this.reason = reason;
    this.hold = hold;
  }
}
/** The wallet lacks the chain coin for fees or account rent: wait for it instead of failing. */
export class WaitForGasError extends Error {}
/** The bought coin is needed as the gas reserve for now: its transfer waits, however long, without using an attempt. */
class WaitForReserveError extends Error {}
/** Only what other work of the wallet has claimed makes its money short: a moment later that work has settled (ADR 0015). */
class WaitForWalletError extends Error {
  readonly waitMs: number;
  constructor(message = "Waiting for the other work of this batch", waitMs = 0) {
    super(message);
    this.waitMs = waitMs;
  }
}
/** Stopped at the last look before the key was used. */
class NotSignedError extends Error {}

/** What a buy's fee limit covers besides its own swap: sends of what it buys, and the second swap of a conversion. */
interface BuyOperation {
  transfers?: number;
  swaps?: number;
  /** Approvals among the built transactions, a cleared allowance included. */
  approvals?: number;
}
/** What one fee check weighs (checkFee). `swapFee`: the built swap's own fee, in place of the planned one. */
type FeeGuard = BuyOperation & { usdIn: number; maxFeePct: number; approves: boolean; gas: bigint | undefined; swapFee?: bigint };
const isApproval = (t: { label: string }): boolean => t.label === "approve" || t.label === "permit2-approve";
/** Every transaction that sets an allowance: an approval, or the clearing of a stale one before it (USDT on Ethereum). */
const setsAllowance = (t: { label: string }): boolean => isApproval(t) || t.label === "approve-reset";
/** Its own approval landed (now or in an earlier try): that fee is paid whether its swap follows or not. */
const approvalLanded = (e: ExecutionRow): boolean => e.txs.some((t) => isApproval(t) && t.state === "confirmed");
/** A buy may go without an approval of its own. Where every swap is sent with one, only when it landed in an earlier try. */
const approvalCovered = (e: ExecutionRow, driver: ChainDriver): boolean => driver.sharesApprovals === true || approvalLanded(e);

const ACTIVE: ExecutionStatus[] = ["pending", "quoted", "simulated", "signed", "submitted"];
const IN_FLIGHT: ExecutionStatus[] = ["signed", "submitted"];
/** Before anything is signed an operator may still cancel; from "simulated" on, the engine owns the execution. */
const PRE_SIGN: ExecutionStatus[] = ["pending", "quoted", "simulated"];
export const MAX_ATTEMPTS = 5;
/**
 * Before anything is signed, an RPC or network failure is not a failed attempt: the operation waits for the network (growing
 * waits from 15 s to 5 min) and its attempts stay for real failures. It gives up only after this long without a usable network.
 */
const RPC_WAIT_WINDOW_MS = 6 * 3_600_000;
const RPC_WAIT_BASE_MS = 15_000;
/** First retry delay of an error that may pass, and of an outside service that is down or rate-limiting. */
const RETRY_BASE_MS = 5_000;
const INFRA_RETRY_BASE_MS = 30_000;
const RETRY_CAP_MS = 300_000;
/** A buy given up on after its retries (an outside service kept failing) pauses its strategy this long. */
const EXHAUSTED_COOLDOWN_MS = 5 * 60_000;
/** A buy skipped for a reason of the strategy or wallet (not of its token) pauses the strategy this long once its money is back. */
const SKIP_COOLDOWN_MS = 10 * 60_000;
const GAS_WAIT_MS = 5 * 60_000;
/** A buy planned on the approval of another one of its batch waits for that one this long in all, and at least this long between two looks. */
const APPROVAL_WAIT_WINDOW_MS = 3_600_000;
const APPROVAL_WAIT_MS = 5_000;
/** Before a swap whose built fee was over the buy's limit is built again: Jupiter prices a route from its last slots (about a minute of them). */
const FEE_REBUILD_WAIT_MS = 15_000;
/** How often a transfer that waits for coin above the gas reserve looks again. */
const RESERVE_WAIT_MS = 5 * 60_000;
/** The largest network fee for a part of a bought coin, percent of it, where no strategy sets one. */
const PART_MAX_FEE_PCT = 2;
/** A buy that needs a signature checks again this often while the vault is locked. */
const VAULT_WAIT_MS = 60_000;
const VAULT_WAIT = "Waiting for the vault to be unlocked: nothing can be signed while it is locked";
const REBROADCAST_MS = 15_000;
/** How long after it was sent a transaction is looked at at its chain's own pace (ChainDriver.pollMs); past that it is a slow one. */
const QUICK_LOOK_MS = 15_000;
/**
 * A quote older than this when the swap is about to be built is asked for again (same request, same checks). The checks between a quote and
 * its swap can wait behind other requests of a rate-limited aggregator (2.1 s apart without a key), up to the driver's 30-second refusal.
 */
const FRESH_QUOTE_MS = 5_000;
const ANALYSIS_MAX_AGE_MS = 24 * 3600_000;
/**
 * A tx is only given up on after this many consecutive "expired" answers, at least EXPIRY_GAP_MS apart: nodes behind one
 * load balancer disagree for a few seconds, and a false "expired" would put a second buy next to one that is mined.
 */
const EXPIRY_CHECKS = 3;
const EXPIRY_GAP_MS = 15_000;
/**
 * The longest wait between two looks for the proof that a transaction never landed (engine/landing.ts); they double from EXPIRY_GAP_MS.
 * Short, because the wallet waits meanwhile. Measured 2026-12-21 on publicnode + mainnet-beta: 1 look of 40 was not answered in full,
 * 9 of 15 with 12 other requests a second beside it, which makes the average extra wait under a second and about 50 s.
 */
const PROOF_GAP_CAP_MS = 60_000;
/** A preparation tx (a token account for the recipient) may send the buy back to quoting this many times; more means something keeps changing. */
const MAX_REQUOTES = 2;
/** What an execution signs at when neither it nor its strategy picks a fee level (manual withdrawals). */
export const DEFAULT_FEE_LEVEL: FeeLevel = "standard";

/**
 * What a withdrawal of the chain's coin keeps on the wallet for its own network fee, next to the fee it is expected to cost.
 * Solana and the simulator charge exactly the fee, and a Solana account must end at 0 or above its rent-exempt minimum, so
 * exactly the fee stays there. EVM gas prices move before sign() reads them again: the most the network can ask, plus 30%.
 */
export async function nativeFeeReserve(driver: ChainDriver, wallet: string, to: string, level: FeeLevel): Promise<{ fee: bigint; reserve: bigint }> {
  const { fee, maxFee } = await driver.estimateTransferFee(wallet, NATIVE, to, level);
  return { fee, reserve: keptFor(driver, maxFee) };
}
const keptFor = (driver: ChainDriver, maxFee: bigint): bigint => (driver.kind === "evm" ? (maxFee * 13n) / 10n : maxFee);

const coinAmount = (chain: ChainKey, amount: bigint): string => `${formatUnits(amount, CHAINS[chain].nativeDecimals)} ${CHAINS[chain].nativeSymbol}`;

/** What the gas reserve kept of a transfer, and what becomes of it; nothing for less than is worth showing. */
function keptNote(chain: ChainKey, amount: bigint, outcome: "follows" | "sent" | "stays"): string | undefined {
  if (formatUnits(amount, CHAINS[chain].nativeDecimals) === "0") return undefined;
  const kept = coinAmount(chain, amount);
  if (outcome === "follows") return `Kept ${kept} on the wallet for network fees; it follows once the wallet has room`;
  if (outcome === "sent") return `Kept ${kept} on the wallet for network fees and sent it later`;
  return `Kept ${kept} on the wallet for network fees`;
}

/** What an execution may take from its wallet, from before it is quoted until its transaction settles. */
interface Claim {
  walletId: string;
  asset: string;
  amount: bigint;
  /** The chain's coin for its fee and the accounts it may open, beside `amount`. */
  coin: bigint;
}

interface Prepared {
  txs: PreparedTx[];
  patch: Partial<ExecutionPatch>;
}

/**
 * What a quote is asked about a buy's delivery. A venue that builds its transaction with the quote (KyberSwap) builds it for the
 * recipient named here, and the built swap is held to that address before it is signed.
 */
const directAsk = (mode: DeliveryMode, toAddress: string | null): Pick<SwapQuoteRequest, "directDelivery" | "recipient"> =>
  mode === "direct" && toAddress ? { directDelivery: true, recipient: toAddress } : { directDelivery: mode === "direct" };

/** The same request for a buy that falls back to the wallet: no venue builds a transaction for the recipient it will not pay. */
const forWallet = ({ recipient: _recipient, ...ask }: SwapQuoteRequest): SwapQuoteRequest => ask;

/**
 * Advances executions through: pending → (quote, limits, price impact, simulate) → signed → submitted →
 * confirmed. Every transition is persisted before the side effect that follows it; the signed raw
 * transaction is stored before broadcast, so after a crash the same transaction is re-broadcast or
 * proven expired — never signed twice for the same step. One execution at a time per wallet keeps
 * nonces ordered; only the token-paid buys of one Solana batch and the assets of one send share their wallet (wallet-work.ts).
 */
export class Executor {
  private busy = new Map<string, number>();
  /** Steps that share their wallet, by execution. */
  private sharing = new Map<string, SharedWork & { walletId: string; since: number }>();
  /** What the steps running now have claimed; a signed transaction carries its claim itself (claims()). */
  private claimed = new Map<string, Claim>();
  /** The height at which each wallet's last transaction was seen confirmed: no balance is read from a node behind it. */
  private landedAt = new Map<string, bigint>();
  /**
   * USD a buy being sized has claimed against the daily caps, until it is stored with its usd_value. Wallets run in
   * parallel, so without it two buys could both read the same headroom and both pass.
   */
  private reserved = new Map<string, { usd: number; strategyId: string | null }>();
  private loop: Loop | null = null;
  /** The next run of the loop looks at everything that is due, not only at the transactions just sent. */
  private hurry = false;
  /** Tokens bought on an analysis over a day old: analysed again, one at a time, once no buy waits. */
  private toAnalyze = new Map<string, { chain: ChainKey; asset: string }>();
  private analyzing = false;
  /** When the loop last looked at the watched transactions, epoch ms. */
  private lookedAt = 0;
  /** Transactions just sent on a chain with its own pace: looked at between two ticks (execution id → which, until when, how often). */
  private watched = new Map<string, { tx: string; until: number; everyMs: number; together: boolean }>();
  /** Where each execution's time goes (measurement only, step-timing.ts). */
  private clock = new StepClock();
  private store: Store;
  private chains: ChainRegistry;
  private vault: Vault;
  private bus: EventBus;
  private prices: PriceService;
  private catalog: TokenCatalog;
  private config: Config;
  readonly health: AssetHealth;
  /**
   * Wallets another component has a transaction in flight on (a bridge leg): no execution of theirs starts meanwhile, so the
   * wallet's nonces stay ordered. Read once per tick.
   */
  walletsHeldByOthers: () => ReadonlySet<string> = () => new Set();

  constructor(deps: {
    store: Store;
    chains: ChainRegistry;
    vault: Vault;
    bus: EventBus;
    prices: PriceService;
    catalog: TokenCatalog;
    config: Config;
    health?: AssetHealth;
  }) {
    this.health = deps.health ?? new AssetHealth(deps.store);
    this.store = deps.store;
    this.chains = deps.chains;
    this.vault = deps.vault;
    this.bus = deps.bus;
    this.prices = deps.prices;
    this.catalog = deps.catalog;
    this.config = deps.config;
  }

  /** Crash recovery: anything that was quoted/simulated but never signed starts over from pending. */
  recover(): void {
    for (const e of this.store.executionsByStatus(["quoted", "simulated"])) {
      this.save(e, { status: "pending", error: "Restarted before signing; re-quoting" });
    }
    for (const { forward, bought } of unrecordedRests(this.store)) {
      this.store.transaction(() => {
        this.setParams(forward, { forwardAsked: bought, note: keptNote(forward.chain, BigInt(bought) - BigInt(forward.amountIn), "follows") });
        this.createRest(this.store.getExecution(forward.id)!);
      });
      this.bus.log("info", "executor.recover", "A transfer had left a part of the bought coin on the wallet; it is owed to the recipient now", {
        executionId: forward.id,
      });
    }
    const inFlight = this.store.executionsByStatus(IN_FLIGHT).length;
    if (inFlight) this.bus.log("info", "executor.recover", `Resuming ${inFlight} in-flight transaction(s) after restart`);
  }

  start(intervalMs = 1500): void {
    this.recover();
    let nextFull = Date.now() + intervalMs;
    const failed = loopFailed(this.bus, "executor");
    this.loop = new Loop({
      every: () => Math.min(this.nextLookIn(), nextFull - Date.now()),
      run: () => {
        const full = this.hurry || Date.now() >= nextFull;
        if (!full && this.nextLookIn() > 0) return; // more transactions share the pace since this look was planned: it comes later
        this.hurry = false;
        this.lookedAt = Date.now();
        if (full) nextFull = Date.now() + intervalMs;
        // Not awaited: a wallet whose step takes long holds up only itself (`busy`), and each step wakes the loop for what follows it.
        for (const step of this.startSteps(full ? undefined : new Set(this.watched.keys()))) step.catch(failed);
      },
      onError: failed,
    });
    this.loop.start();
  }

  /** Something may be due now (a batch was planned, a wallet is free): the loop looks at once instead of at its next tick. */
  wake(): void {
    this.hurry = true;
    this.loop?.wake();
  }

  /** The wait before the watched transactions are looked at again: their chain's pace, shared between them. */
  private nextLookIn(): number {
    const now = Date.now();
    for (const [id, w] of this.watched) if (w.until <= now) this.watched.delete(id);
    if (this.watched.size === 0) return Infinity;
    const paces = [...this.watched.values()];
    const turns = Math.max(1, paces.filter((w) => !w.together).length);
    return this.lookedAt + Math.max(...paces.map((w) => w.everyMs)) * turns - now;
  }

  private watch(e: ExecutionRow): void {
    try {
      const row = this.store.getExecution(e.id);
      // A transaction a venue lands (SignedTx.order) keeps the idle tick: until its id is known each look reads the wallet's history.
      const quick = row?.status === "submitted" && !row.txs.some((t) => t.state === "submitted" && t.signed.order);
      const everyMs = quick ? this.chains.get(row.chain).pollMs : undefined;
      const sent = (r: ExecutionRow | null) => r?.txs.find((t) => t.state === "submitted")?.signed.hash;
      const tx = sent(row);
      if (everyMs === undefined || tx === undefined) this.watched.delete(e.id);
      // Each transaction of an execution (an approval, then its swap) has its own time from when it was sent.
      else if (tx !== this.watched.get(e.id)?.tx && tx !== sent(e))
        // The transfers of a send are one look, too: only the lowest nonce is asked about (transferSteps).
        this.watched.set(e.id, {
          tx,
          until: Date.now() + QUICK_LOOK_MS,
          everyMs,
          together: this.chains.get(e.chain).looksTogether === true || this.sharing.get(e.id)?.kind === "transfer",
        });
      if (this.watched.has(e.id)) this.loop?.wake(this.nextLookIn());
    } catch {
      this.watched.delete(e.id); // the database closed under a running step (shutdown)
    }
  }

  stop(): void {
    this.loop?.stop();
  }

  /**
   * Runs `fn` while this wallet's turn is taken, so no execution step of it runs at the same time (a bridge signing on the same
   * nonce sequence); null, without calling `fn`, when a step of the wallet is running now.
   */
  async exclusive<T>(walletId: string, fn: () => Promise<T>): Promise<T | null> {
    if (this.busy.has(walletId) || [...this.sharing.values()].some((s) => s.walletId === walletId)) return null;
    this.busy.set(walletId, Date.now());
    try {
      return await fn();
    } finally {
      this.busy.delete(walletId);
    }
  }

  /** Whether a transaction of this wallet is signed or sent and not settled: a new one would race its nonce. */
  inFlight(walletId: string): boolean {
    return this.store.executionsByStatus(IN_FLIGHT).some((e) => e.walletId === walletId);
  }

  /** Its last finished round and its oldest open step, epoch ms. */
  pulse(): Pulse {
    return {
      lastTickAt: this.loop?.endedAt || null,
      openSince: oldestOf(new Map([...this.busy, ...[...this.sharing].map(([id, s]) => [id, s.since] as const)])),
    };
  }

  /** Waits (up to timeoutMs) for the steps in progress. Call after stop(); a signed transaction is already stored before it is sent. */
  async drain(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.busy.size + this.sharing.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  /** Starts what each wallet may do next: one step, or the buys of a batch that share it (with `only`, of these executions). Resolves when the started steps finish. */
  async tick(only?: ReadonlySet<string>): Promise<void> {
    await Promise.all(this.startSteps(only));
  }

  private startSteps(only?: ReadonlySet<string>): Promise<void>[] {
    const killSwitch = this.store.getSettings().killSwitch;
    // All of them: buys the emergency stop holds stay due, and a limit would let them hide the owner's withdrawal behind them.
    const due = this.store.dueExecutions(ACTIVE);
    const inFlight = this.store.executionsByStatus(IN_FLIGHT);
    const heldByOthers = this.walletsHeldByOthers();
    const byWallet = new Map<string, ExecutionRow[]>();
    for (const e of due) {
      if (only && !only.has(e.id)) continue;
      if (killSwitch && e.status === "pending" && this.stoppable(e)) continue;
      if (isOwnersSend(e) && this.coinOfSendWaits(e)) continue;
      const rows = byWallet.get(e.walletId);
      if (rows) rows.push(e);
      else byWallet.set(e.walletId, [e]);
    }
    if (due.length === 0 && !inFlight.some(mayBeSent)) this.analyzeNext();
    const jobs: Promise<void>[] = [];
    for (const [walletId, rows] of byWallet) {
      if (this.busy.has(walletId)) continue;
      // A transaction a node may hold keeps its wallet until it settles, due or not: between two checks of it (a retry after an RPC error,
      // the gap between expiry checks) another execution would read the pending nonce and the router's allowance as if it did not exist, sign
      // on the same nonce, and spend the allowance its swap relies on. Buys of one batch without a nonce keep only what they claimed.
      const driver = this.chains.get(rows[0]!.chain); // a wallet is listed with its first row
      const steps = nextSteps({
        due: rows,
        inFlight: inFlight.filter((e) => e.walletId === walletId),
        running: new Map([...this.sharing].filter(([, s]) => s.walletId === walletId)),
        heldByOthers: heldByOthers.has(walletId),
        sharedWork: (e) => this.sharedWork(e),
        mayBeSent,
        maxSweep: driver.sweepMax ?? 0, // whether a batch's forwards share transactions at all is decided in sharedForward
        maxTransfers: driver.queuedTransfers ?? 0,
        now: Date.now(),
        maxLegs: Math.max(...rows.map((e) => this.maxLegs(e))),
      });
      for (const step of steps) jobs.push(this.run(walletId, step));
    }
    return jobs;
  }

  private maxLegs(e: ExecutionRow): number {
    return this.config.parallelLegs ? (this.chains.get(e.chain).parallelBuys?.(e.assetIn) ?? 1) : 1;
  }

  private maxSweep(e: ExecutionRow): number {
    const driver = this.chains.get(e.chain);
    return this.config.sweep && driver.buildSweep ? (driver.sweepMax ?? 0) : 0;
  }

  /**
   * A forward that may share its transaction, or does: the first transaction of a token that an automatic buy brought. The chain's coin
   * goes alone (it also pays the fees), and so does whatever a shared transaction already failed for.
   */
  private sharedForward(e: ExecutionRow): SharedWork | null {
    const batchId = e.parentId ? this.store.getExecution(e.parentId)?.batchId : null;
    if (!batchId) return null;
    const open = openTx(e);
    if (open) return open.sweep ? { batchId, kind: "forward", group: open.signed.hash } : null;
    if (e.txs.length > 0 || e.assetIn === NATIVE || e.params.runAlone === true || this.maxSweep(e) < 2) return null;
    if (this.modeFor(e) === "paper" && e.chain !== "mock") return null;
    return { batchId, kind: "forward", group: null };
  }

  /**
   * An asset of a send of several that may go beside the others of it (ADR 0035): on the next nonce where the chain has them, else in a
   * transaction it shares. Only its first transaction: one tried again has the wallet to itself, as every withdrawal had. Without nonces
   * the coin also goes alone, after the rest: it pays their fees.
   */
  private sharedSend(e: ExecutionRow): SharedWork | null {
    if (!isOwnersSend(e)) return null;
    const batchId = `send:${String(e.params.groupId)}`;
    const open = openTx(e);
    if (open?.sweep) return { batchId, kind: "forward", group: open.signed.hash, send: true };
    if (e.params.runAlone === true || e.txs.some((t) => t !== open)) return null;
    const driver = this.chains.get(e.chain);
    // Before the switches: what is out is followed together whatever they say, or a lower nonce the network forgot would hold the others for ever.
    if (open && driver.queuedTransfers) return { batchId, kind: "transfer", nonce: open.signed.validity.nonce ?? null };
    if (this.modeFor(e) === "paper" && e.chain !== "mock") return null;
    if (driver.queuedTransfers) return { batchId, kind: "transfer", nonce: null };
    if (open || e.assetIn === NATIVE || !driver.buildSweep || (driver.sweepMax ?? 0) < 2) return null;
    return { batchId, kind: "forward", group: null, send: true };
  }

  /**
   * The chain's coin goes last of the withdrawals of one group: the others pay their fees in it. Where nonces keep the order of the
   * owner's send it follows once they are sent, else once they are over.
   */
  private coinOfSendWaits(e: ExecutionRow): boolean {
    if (e.kind !== "withdraw" || typeof e.params.groupId !== "string" || e.assetIn !== NATIVE || !PRE_SIGN.includes(e.status)) return false;
    const before = ["held", ...(isOwnersSend(e) && this.chains.get(e.chain).queuedTransfers ? [...PRE_SIGN, "signed"] : ACTIVE)];
    const { n } = this.store.db
      .prepare(
        `SELECT COUNT(*) n FROM executions WHERE kind = 'withdraw' AND wallet_id = ? AND id != ? AND asset_in != ? AND json_extract(params, '$.groupId') = ?
         AND status IN (${before.map(() => "?").join(", ")})`,
      )
      .get(e.walletId, e.id, NATIVE, e.params.groupId, ...before) as { n: number };
    return Number(n) > 0;
  }

  private putBehindTheOthers(e: ExecutionRow): void {
    // The owner's stays due: startSteps passes it over until its turn has come.
    const nextAttemptAt = isOwnersSend(e) ? 0 : Date.now() + 10_000;
    this.advance(e, PRE_SIGN, { status: "pending", error: "Waiting for the other assets of this withdrawal to go first", nextAttemptAt });
  }

  /**
   * The batch whose other buys may run beside this one, or null: a token-paid automatic buy on a chain without nonces. A conversion is
   * not (what it buys is the input of the next buy), nor a buy that stepped back to be one (`runAlone`). A sent one stays what it was
   * when the setting is turned off.
   */
  private sharedWork(e: ExecutionRow): SharedWork | null {
    if (e.kind === "forward") return this.sharedForward(e);
    if (e.kind === "withdraw") return this.sharedSend(e);
    if (e.kind !== "auto_buy" || !e.batchId || conversionFor(e) || e.params.runAlone === true) return null;
    const sentShared = e.txs.some((t) => (t.state === "signed" || t.state === "submitted") && t.coinClaim !== undefined);
    return sentShared || this.maxLegs(e) > 1 ? { batchId: e.batchId, kind: "leg", spends: e.assetIn } : null;
  }

  private async run(walletId: string, { rows, shared }: WalletStep): Promise<void> {
    const [row] = rows;
    if (!row) return;
    const all = rows.length > 1 ? rows : this.sweepOf(row);
    if (shared) for (const e of all) this.sharing.set(e.id, { ...shared, walletId, since: Date.now() });
    else this.busy.set(walletId, Date.now());
    try {
      if (shared?.kind === "transfer") await this.transferSteps(rows);
      else await (shared?.kind === "forward" ? this.sweepStep(all) : this.step(row));
    } finally {
      if (shared) for (const e of all) this.sharing.delete(e.id);
      else this.busy.delete(walletId);
    }
  }

  /**
   * The transfers of a send that wait on the chain, the lowest nonce first. While that one waits none of the others can have landed: they are
   * asked about only when it is over, or when it is time to send their bytes again.
   */
  private async transferSteps([first, ...others]: ExecutionRow[]): Promise<void> {
    if (!first) return;
    await this.step(first);
    const over = !IN_FLIGHT.includes(this.store.getExecution(first.id)?.status ?? "failed");
    const again = (e: ExecutionRow) => Date.now() - (openTx(e)?.lastBroadcastAt ?? 0) > REBROADCAST_MS;
    await Promise.all(others.filter((e) => over || again(e)).map((e) => this.step(e)));
  }

  /** The executions whose open transaction is this one's: they are looked at, sent and settled together. */
  private sweepOf(e: ExecutionRow): ExecutionRow[] {
    const open = openTx(e);
    if (!open?.sweep) return [e];
    const rows = open.sweep.flatMap((id) => (id === e.id ? [e] : (this.store.getExecution(id) ?? [])));
    return rows.filter((r) => openTx(r)?.signed.hash === open.signed.hash);
  }

  private sharesWallets(driver: ChainDriver): boolean {
    return driver.parallelBuys !== undefined && (this.config.parallelLegs || this.config.sweep);
  }

  /** How to read this wallet so that no node answers with the state from before its last transaction seen since the engine started. */
  readLanded(walletId: string): { atHeight?: bigint } {
    const landed = this.landedAt.get(walletId);
    return landed === undefined ? {} : { atHeight: landed };
  }

  /** Where steps follow each other at once, a node that hasn't seen the last one land would answer with the balance before it. */
  private readAt(walletId: string, driver: ChainDriver): { atHeight?: bigint } {
    return this.sharesWallets(driver) ? this.readLanded(walletId) : {};
  }

  /** What other work of the wallet may still take: transactions that can land, and steps that are being prepared. */
  private claims(walletId: string, exceptId: string): Map<string, Claim> {
    const out = new Map<string, Claim>();
    for (const e of this.store.executionsByStatus(["quoted", "simulated", ...IN_FLIGHT])) {
      if (e.walletId !== walletId || e.id === exceptId || isClose(e)) continue;
      const open = openTx(e);
      out.set(e.id, { walletId, asset: e.assetIn, amount: BigInt(open?.amountIn ?? e.amountIn), coin: BigInt(open?.coinClaim ?? "0") });
    }
    for (const [id, c] of this.claimed) if (c.walletId === walletId && id !== exceptId) out.set(id, c);
    return out;
  }

  private analyzeNext(): void {
    const [next] = this.toAnalyze;
    if (this.analyzing || !next) return;
    const [key, { chain, asset }] = next;
    this.toAnalyze.delete(key);
    this.analyzing = true;
    // A failure leaves the old analysis; the token's next buy asks for it again.
    void withRpcPriority(3, () => this.catalog.analyze(chain, asset))
      .catch(() => undefined)
      .finally(() => {
        this.analyzing = false;
      });
  }

  /** Runs one execution until it is terminal or waiting on the chain. For tests and manual actions. */
  async drive(id: string, maxSteps = 50): Promise<ExecutionRow> {
    for (let i = 0; i < maxSteps; i++) {
      const e = this.store.getExecution(id)!;
      if (!ACTIVE.includes(e.status)) return e;
      await this.step(e);
    }
    return this.store.getExecution(id)!;
  }

  private async step(e: ExecutionRow): Promise<void> {
    if (openTx(e)?.sweep) return this.sweepStep(this.sweepOf(e));
    this.clock.start(e);
    try {
      // Confirming what was sent and moving the owner's money out go before buys and background scans at a shared RPC.
      const urgent = e.status === "signed" || e.status === "submitted" || e.kind === "withdraw" || e.kind === "forward";
      await withWaitMeter(
        (kind, ms) => this.clock.add(e.id, kind, ms),
        () =>
          withRpcPriority(urgent ? 0 : 1, async () => {
            if (e.status === "pending" || e.status === "quoted" || e.status === "simulated") await this.begin(e);
            else if (e.status === "signed" || e.status === "submitted") await this.track(e);
          }),
      );
    } catch (err) {
      let current: ExecutionRow | null;
      try {
        current = this.store.getExecution(e.id);
      } catch {
        // The database closed under a running step (a shutdown past its grace period): nothing can be recorded, and nothing was
        // half-written, since every transition is persisted before its side effect.
        return;
      }
      // Deleted while the step ran (its wallet was removed): there is nothing left to update, and the loop goes on.
      if (current) this.handleError(current, err);
      else this.bus.log("warn", "executor.gone", `Execution ${e.id} was deleted while it ran: ${errorMessage(err)}`, { executionId: e.id });
    } finally {
      this.reserved.delete(e.id);
      this.claimed.delete(e.id);
      this.clock.stop(e);
      this.watch(e);
      const after = this.progress(e);
      if (after === "ended") this.logTiming(e.id);
      // One execution per wallet at a time: a batch of N legs and their forwards would otherwise wait out a whole idle tick between
      // any two of its 2N steps. Only a step that got somewhere speeds the loop up: one that waits or keeps failing has its own next time.
      if (after !== "waits") this.wake();
      await this.recordLostFee(e.id);
    }
  }

  /** What a step of `e` came to: it ended (its wallet is free), it has a next step to make now, or it waits (for the chain, a retry, the owner). */
  private progress(e: ExecutionRow): "ended" | "goes_on" | "waits" {
    try {
      const row = this.store.getExecution(e.id);
      if (row === null || !ACTIVE.includes(row.status)) return "ended";
      return row.status !== e.status && !IN_FLIGHT.includes(row.status) && row.nextAttemptAt <= Date.now() ? "goes_on" : "waits";
    } catch {
      return "waits"; // the database closed under a running step (shutdown)
    }
  }

  /** Runs `fn` and adds how long it took to the execution's `phase`; the result and any error pass through unchanged. */
  private async timed<T>(id: string, phase: TimedPhase, fn: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await fn();
    } finally {
      this.clock.add(id, phase, Date.now() - started);
    }
  }

  /** A confirmed buy or transfer: where its time went, one debug event that the batch's trace reads (trace.ts). Never throws. */
  private logTiming(id: string): void {
    const timing = this.clock.finish(id);
    if (!timing) return;
    try {
      const e = this.store.getExecution(id);
      if (e?.status !== "confirmed") return;
      const batchId = e.batchId ?? this.store.buyBehind(e)?.batchId ?? null;
      this.bus.log("debug", "executor.timing", `${e.kind} took ${(timing.total / 1000).toFixed(1)} s`, {
        executionId: e.id,
        batchId,
        kind: e.kind,
        chain: e.chain,
        timing,
      });
    } catch {
      // Measurement only: a closed database (shutdown) loses one line, nothing else.
    }
  }

  // ------------------------------------------------------------------ preparation

  private async begin(e: ExecutionRow): Promise<void> {
    const wallet = this.store.getWallet(e.walletId);
    if (!wallet) throw new PermanentError("Wallet was deleted");
    if (!wallet.enabled) throw new SkipError("Wallet is disabled");
    const driver = this.chains.get(e.chain);
    if (await this.reviveExpired(e, driver)) return;
    // Its money is back in the pot already (an older engine, or an operator, returned it): running it too would spend it twice.
    if (isPotFunded(e) && this.store.hasReturnedCredit(e.id)) {
      this.advance(e, PRE_SIGN, { status: "skipped", error: "Not bought: its money was already returned to the pot" });
      return;
    }
    if (this.superseded(e) || this.keyRevoked(e)) return;
    if (this.coinOfSendWaits(e)) return this.putBehindTheOthers(e);
    const opens = this.stockSessionClosed(e);
    if (opens) return this.waitForSession(e, PRE_SIGN, opens, e.attempts);
    // Written by an older version after one low balance read: a refused buy gives all of its money back now (clampToBalance).
    if (e.params.unbackedAmount !== undefined) this.setParams(e, { unbackedAmount: undefined });
    // A token set aside (no route, no reference price, …) is not asked about again before its next check: the buy goes straight
    // back to the pot, so one token that can't be bought costs no quotes and holds up nothing else.
    const blocked =
      e.kind === "auto_buy" && isPotFunded(e) && e.txs.length === 0 && e.assetOut
        ? this.health.blockedFor(e.chain, e.assetOut, e.strategyId ? this.store.getStrategy(e.strategyId) : null)
        : null;
    if (blocked) {
      const until = new Date(blocked.nextCheckAt).toISOString().slice(0, 16).replace("T", " ");
      throw new DeferError(`${blocked.reason ?? "the token can't be bought right now"} (checked again after ${until} UTC)`, { scope: "none" });
    }
    const mode = this.modeFor(e);
    const dryRun = mode === "paper" && e.chain !== "mock";
    if (dryRun && this.onlyForReal(e)) throw new PermanentError("Live trading is off, so this was not signed; nothing was sent");
    // A buy that will be signed waits while the vault is locked, without quoting and without using an attempt: nothing can sign
    // it, and asking the DEX meanwhile only spends its rate limit. It goes on by itself once the vault is unlocked.
    if ((mode === "live" || e.chain === "mock") && wallet.secret && !this.vault.unlocked) {
      const waiting = this.advance(e, PRE_SIGN, { status: "pending", error: VAULT_WAIT, nextAttemptAt: Date.now() + VAULT_WAIT_MS });
      if (waiting && waiting.params.waitingFor !== "vault") this.noteError(waiting, { waitingFor: "vault" });
      this.bus.logThrottled("vault:locked", 30 * 60_000, "warn", "executor.vault_locked", `${VAULT_WAIT}.`, { executionId: e.id });
      return;
    }
    // Every move before signing is conditional on the status: a cancel that lands while an RPC call is awaited must win.
    const started = this.advance(e, PRE_SIGN, { mode, attempts: e.attempts + 1 });
    if (!started) return;
    e = started;
    // The retry window is the market's: what the emergency stop, a locked vault, missing coin or a closed session took doesn't use it up.
    const retry = marketRetryOf(e.params);
    if (retry) {
      const now = Date.now();
      this.setParams(e, { marketRetry: { count: retry.count, until: retry.until + Math.max(0, now - (retry.due ?? now)), due: now } });
    }
    // What the pot handed this buy, before anything (limits, the balance) changes its amount: what settles against it later.
    if (isPotFunded(e) && e.params.potAmountIn === undefined) this.setParams(e, { potAmountIn: e.amountIn });

    const prepared = await this.timed(e.id, "quote", () =>
      isTransfer(e) ? this.prepareTransfer(e, wallet, driver) : isClose(e) ? this.prepareClose(e, wallet, driver) : this.prepareBuy(e, wallet, driver),
    );
    const quoted = this.advance(e, PRE_SIGN, { ...prepared.patch, status: "quoted", error: null });
    if (!quoted) return;
    e = quoted;
    // The network answered: a later wait for it starts its window afresh.
    if (e.params.rpcWaitSince !== undefined || e.params.waitingFor !== undefined || e.params.limitHit !== undefined) {
      this.noteError(e, {
        limitHit: undefined,
        rpcWaitSince: undefined,
        rpcWaits: undefined,
        errorCode: undefined,
        errorDetail: undefined,
        waitingFor: undefined,
      });
    }

    if (dryRun) return this.paperFill(e, wallet, driver, prepared.txs);

    if (!wallet.secret) throw new PermanentError("Watch-only wallet: import its private key to trade");
    this.assertLiveAllowed(e);
    // Last look before signing: the strategy may have been reconfigured while this buy was quoted.
    if (this.superseded(e)) return;
    const committed = this.advance(e, ["quoted"], { status: "simulated" });
    if (!committed) return;
    await this.signAndSend(committed, wallet, driver, prepared.txs, 0);
  }

  /**
   * A pot buy planned with an earlier configuration of its strategy (replan.ts) is not signed: it is cancelled and its money goes
   * back to the pot as free money, for the current plan. Only before signing (pending or quoted); true when it was retired.
   */
  private superseded(e: ExecutionRow): boolean {
    if (e.status !== "pending" && e.status !== "quoted") return false;
    const s = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    if (!s || !isStaleBuy(this.store, s, e)) return false;
    const moved = this.store.transaction(() => {
      const next = this.store.transitionExecution(e.id, ["pending", "quoted"], { status: "cancelled", error: `Cancelled: ${SUPERSEDED}`, nextAttemptAt: 0 });
      if (next) settleUnspent(this.store, next, SUPERSEDED, { free: retiredMoneyIsFree(this.store, s, next) });
      return next;
    });
    if (moved) {
      this.bus.publish({ type: "execution", execution: publicExecution(moved) });
      this.bus.log("info", "executor.superseded", `${s.name}: a buy planned before the strategy's last change was not signed; its money is back in the pot`, {
        executionId: e.id,
        strategyId: s.id,
      });
    }
    return true;
  }

  /** Moves an execution on only while it is still in one of `from`; null when someone else (a cancel) got there first. */
  private advance(e: ExecutionRow, from: ExecutionStatus[], patch: Partial<ExecutionPatch>): ExecutionRow | null {
    const next = this.store.transitionExecution(e.id, from, patch);
    if (next) this.bus.publish({ type: "execution", execution: publicExecution(next) });
    return next;
  }

  /**
   * A tx given up on as expired may turn up on chain after all (the nodes that said "no receipt" were behind). Before
   * anything is signed again, ask once more about the txs on that nonce: if one landed, or is waiting again, it is tracked
   * again instead of replaced. So is one that moves money and was given up on without a proof (an older engine, the operator's retry
   * of a failed one): track() looks for the proof and decides.
   */
  private async reviveExpired(e: ExecutionRow, driver: ChainDriver): Promise<boolean> {
    const last = e.txs.findLast((t) => t.state === "expired");
    if (!last) return false;
    const nonce = last.signed.validity.nonce;
    for (const [index, t] of e.txs.entries()) {
      if (t.state !== "expired" || t.neverLanded) continue;
      const unproven = movesMoney(e, t);
      if (!unproven && t.signed.validity.nonce !== nonce) continue;
      const status = await driver.getTxStatus(t.signed);
      if (status.state === "expired" && !unproven) continue;
      const checks = status.state === "expired" ? { expiredChecks: EXPIRY_CHECKS - 1 } : { expiredChecks: undefined, lastExpiredCheckAt: undefined };
      // Buys that share the wallet may have claimed this one's money since: its swap is quoted and its money claimed again after the approval.
      const again = isApproval(t) && this.sharing.has(e.id) ? { requoteAfter: true } : {};
      const txs = e.txs.map((x, i) => (i === index ? { ...x, state: "submitted" as const, ...checks, ...again } : x));
      if (!this.advance(e, PRE_SIGN, { status: "submitted", txs, error: null, nextAttemptAt: 0 })) return true; // cancelled meanwhile: nothing more to do
      this.bus.log(
        "warn",
        "executor.revived",
        `${t.label} ${t.signed.hash} ${status.state === "expired" ? "looks expired, without a proof" : `looked expired but is ${status.state}`}; tracking it again instead of signing a replacement`,
        { executionId: e.id },
      );
      return true;
    }
    return false;
  }

  /** The nonce a replacement must reuse; see Executor.track. Not one of a tx proven dead: another tx of ours is mined on it. */
  private reusableNonce(e: ExecutionRow, label: string): number | undefined {
    const expired = e.txs.filter((t) => t.state === "expired" && !t.neverLanded && t.label === label && t.signed.validity.nonce !== undefined);
    const nonce = expired.at(-1)?.signed.validity.nonce;
    if (nonce === undefined) return undefined;
    // Two txs on one nonce have both looked expired through the full check: nothing of ours is on it, a fresh nonce is safe.
    return expired.filter((t) => t.signed.validity.nonce === nonce).length >= 2 ? undefined : nonce;
  }

  private modeFor(e: ExecutionRow): "paper" | "live" {
    if (e.chain === "mock") return "paper"; // the simulator runs the full pipeline but never touches real funds
    if (this.simulatedFunds(e)) return "paper";
    if (e.parentId) return this.store.getExecution(e.parentId)?.mode ?? "paper";
    const live = this.config.allowLive && this.store.getSettings().tradingMode === "live";
    // A one-time run's buys, and what a person asked for, keep the mode they were confirmed in: paper stays paper; live goes live only while live is still on (onlyForReal: else it fails).
    if (e.params.runMode === "paper") return "paper";
    return live ? "live" : "paper";
  }

  /** Money that only exists in a test: a simulated deposit or a batch fed by simulated deposits. */
  private simulatedFunds(e: ExecutionRow): boolean {
    if (e.params.simulated === true) return true;
    return e.depositId ? Boolean(this.store.getDeposit(e.depositId)?.simulated) : false;
  }

  /**
   * What a person confirmed live, and strategies' money taken by a withdrawal (ADR 0006), goes for real or not at all: filled on paper
   * after live was switched off, it would count as done while the wallet still holds the money. The engine's own close is skipped instead.
   */
  private onlyForReal(e: ExecutionRow): boolean {
    if (this.simulatedFunds(e)) return false;
    if (committedOf(e) || committedFeeOf(e)) return true;
    return e.params.runMode === "live" && (e.kind === "withdraw" || e.kind === "manual_buy" || (isClose(e) && !isAutoClose(e)));
  }

  /**
   * The size a strategy's buy of a thin token is cut to (docs/adr/0004-thin-tokens-buy-in-slices.md), or null: the token's last
   * measurement (not older than a day) says the size covering this buy costs more than the strategy's impact limit, and a smaller
   * measured size passes it. Never below the smallest buy whose network fee fits the strategy's fee limit (a slice the fee check
   * refuses buys nothing), and never when that can't be told. It only makes a buy smaller; the live quote checks still decide.
   */
  private async liquidityCap(
    e: ExecutionRow,
    strategy: StrategyRow | null,
    usdIn: number | null,
    driver: ChainDriver,
    wallet: WalletRow,
  ): Promise<number | null> {
    const assetOut = e.assetOut;
    if (e.kind !== "auto_buy" || !strategy || usdIn === null || !assetOut || assetOut === NATIVE) return null;
    if (e.params.cash === true || conversionFor(e) || !isPotFunded(e)) return null;
    // A one-time run and a closing strategy's final investment spend what the owner chose now: no slices left for later.
    if (typeof e.params.runId === "string" || strategy.lifecycle === "closing") return null;
    const measured = lastTradability(this.store, e.chain, assetOut);
    const limitPct = strategy.maxPriceImpactBps / 100;
    // Made smaller once: an earlier try's slice stays the slice, however often the market refuses it.
    const chosen = typeof e.params.sliceUsd === "number" ? e.params.sliceUsd : null;
    if (chosen !== null) return chosen < usdIn ? chosen : null;
    const cap =
      liquidityCapUsd(measured, usdIn, limitPct, new Date().toISOString()) ??
      // The live market refused the whole buy although the measurement said it fits (ADR 0008): the next proven size down.
      (e.params.smallerSlice === true ? smallerSliceUsd(measured, usdIn, limitPct) : null);
    if (cap === null) return null;
    // A slice under the smallest order of the only venue that fills the token would be refused there.
    const venueUsd = venueMinimum({ store: this.store, driver, health: this.health }, strategy, assetOut, cap)?.needUsd ?? 0;
    if (strategy.maxFeePct === null) return Math.max(cap, venueUsd) < usdIn ? Math.max(cap, venueUsd) : null;
    // A buy of a shared fee budget keeps its allowance, up to the most one buy's fee may be of it.
    const feePct = typeof e.params.feeAllowanceUsd === "number" ? legFeePct(strategy) : strategy.maxFeePct;
    const fee = await buyFee(driver, this.feeLevel(e), e.assetIn, {
      vault: wallet.keySource === "contract",
      transfers: plannedTransfers(strategy.destination),
      assetOut,
      approved: approvalLanded(e),
      ...this.knownGas(e, strategy, driver, wallet),
      seen: this.store.seenSwapFees(strategy.id, wallet.id),
    }).catch(() => null);
    const feeUsd = fee === null ? null : await this.prices.valueUsd(e.chain, NATIVE, fee + BigInt(e.feeNative ?? "0")).catch(() => null);
    if (feeUsd === null) return null;
    // Up to the next cent: a floor rounded down would put the fee a hair over the limit.
    const cut = Math.max(cap, venueUsd, Math.ceil((100 * feeUsd * 100) / feePct) / 100);
    return cut < usdIn ? cut : null;
  }

  /** The gas the fee check will weigh, as far as it is known before the quote: this buy's last one, or the token's (Store.lastSwapRoutes). */
  private knownGas(e: ExecutionRow, strategy: StrategyRow, driver: ChainDriver, wallet: WalletRow): { gas?: bigint } {
    const typical = driver.typicalSwapGas;
    if (!driver.sharesApprovals || typical === undefined || approvalLanded(e)) return {};
    if (wallet.keySource === "contract" || typeof e.params.feeAllowanceUsd === "number") return {};
    const last = this.store.lastSwapRoutes(strategy.id, wallet.id).get(e.assetOut!);
    const ratio = plannedFeeRatio(Math.max(swapRouteOf(e.params)?.gas ?? 0, last?.gas ?? 0), typical);
    return { gas: BigInt(Math.ceil(ratio * Number(typical))) };
  }

  private feeLevel(e: ExecutionRow): FeeLevel {
    return (
      (e.params.feeLevel as FeeLevel | undefined) ??
      (e.strategyId ? (this.store.getStrategy(e.strategyId)?.feeLevel as FeeLevel | undefined) : undefined) ??
      DEFAULT_FEE_LEVEL
    );
  }

  /** Vault wallets (non-custodial): the wallet address is the vault, the sealed secret is the operator key. */
  private vaultContext(wallet: WalletRow, driver: ChainDriver): { support: VaultSupport; operator: string } | null {
    if (wallet.keySource !== "contract") return null;
    if (!driver.vault || !wallet.vault) throw new PermanentError("This network has no vault support configured");
    if (!wallet.vault.deployed) throw new SkipError("The vault isn't deployed yet: sign the creation transaction in Wallets");
    return { support: driver.vault, operator: wallet.vault.operator };
  }

  /** Fail early with an actionable message instead of a revert when the owner's policy lags behind the basket. */
  private async assertVaultAllows(wallet: WalletRow, vault: { support: VaultSupport; operator: string }, assetIn: string, assetOut: string): Promise<void> {
    const state = await vault.support.readVault(
      wallet.address,
      [assetIn, assetOut].filter((a) => a !== NATIVE),
    );
    if (state.paused) throw new SkipError("The vault owner paused the service");
    if (state.operator?.toLowerCase() !== vault.operator.toLowerCase()) throw new SkipError("The vault owner revoked this service's operator key");
    const policy = (t: string) => state.policies.find((p) => p.token.toLowerCase() === t.toLowerCase());
    if (assetIn !== NATIVE && !policy(assetIn)?.allowIn)
      throw new SkipError(`The vault doesn't allow spending ${assetIn}; ask the owner to sign a policy update`);
    if (!policy(assetOut)?.allowOut) throw new SkipError(`The vault doesn't allow buying ${assetOut}; sign the policy update in Wallets`);
  }

  /**
   * When a stock buy may not start now because its strategy's pricing policy buys stocks only in some US sessions (STRICT_MARKET_HOURS:
   * the regular one; EXTENDED_HOURS: also pre-market and after-hours, where a source prices them): the next time it may, else null.
   * The scheduler plans those legs to start at the open; this holds any that comes due while the market is closed all the same
   * (a retry, a leg planned during the session, a holiday the calendar gets wrong). A manual buy and a run the owner forced are
   * the owner's explicit choice and go ahead; a disabled or deleted strategy's buy is left to prepareBuy, which skips it.
   */
  private stockSessionClosed(e: ExecutionRow): Date | null {
    if (e.kind !== "auto_buy" || e.params.forced === true) return null;
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    if (!(strategy?.enabled || (strategy && typeof e.params.runId === "string"))) return null;
    const gate = stockWindow(strategy.pricingPolicy, new Date(), { extendedSource: this.catalog.references.hasExtendedSource() });
    if (gate.open) return null;
    if (this.store.getToken(e.chain, e.assetOut!)?.assetClass !== "stock") return null;
    return gate.nextCheckAt;
  }

  /** Back to waiting for the session: not a failed attempt, and the daily caps count the buy on the day it can run. */
  private waitForSession(e: ExecutionRow, from: ExecutionStatus[], opens: Date, attempts: number): void {
    this.advance(e, from, { status: "pending", error: stockLegWaits(opens), attempts, nextAttemptAt: opens.getTime(), notBefore: opens.toISOString() });
  }

  /**
   * The emergency stop halts buys (and gas top-ups) and everything an API key sends: a key gone wrong is a reason to press it. The owner's
   * own withdrawals and forwards of what was already bought stay possible.
   */
  private stoppable(e: ExecutionRow): boolean {
    // The owner's own close of token accounts goes on during the stop; the one the engine started by itself does not (ADR 0026).
    return e.kind === "auto_buy" || e.kind === "manual_buy" || e.kind === "gas_topup" || isAutoClose(e) || startedByKey(this.store, e);
  }

  /** A send that its API key may no longer make: cancelled before anything (more) of it is signed, its money stays on the wallet. True when so. */
  private keyRevoked(e: ExecutionRow): boolean {
    const why = sendKeyEnded(this.store, e);
    if (!why) return false;
    const row = cancelRevokedSend(this.store, e.id, PRE_SIGN, why);
    if (row) {
      this.bus.publish({ type: "execution", execution: publicExecution(row) });
      this.bus.log("warn", "executor.key-revoked", `Not signed: ${why}`, { executionId: e.id });
    }
    return true;
  }

  private emergencyStopped(e: ExecutionRow): string | null {
    return this.stoppable(e) && this.store.getSettings().killSwitch ? "emergency stop is on" : null;
  }

  /** Why a signed-but-never-sent tx must not go out now, or null. */
  private firstSendBlocked(e: ExecutionRow): string | null {
    const settings = this.store.getSettings();
    const stopped = this.emergencyStopped(e);
    if (stopped) return stopped;
    if (e.chain === "mock") return null;
    if (!(this.config.allowLive && settings.tradingMode === "live" && e.mode === "live")) return "live trading is off";
    return null;
  }

  /**
   * Why a tx that no node has seen must never go out, or null: what the signature needed (lastLook) no longer holds. Unlike a switch that
   * is off for now, waiting would keep its row, what it claims and, on a chain without expiry, its nonce for as long as it lasts.
   */
  private neverToBeSent(e: ExecutionRow): string | null {
    if (!this.store.getWallet(e.walletId)?.enabled) return "its wallet was disabled";
    return this.recipientRemoved(e) ? "the recipient is no longer in the address book" : null;
  }

  /** Defense in depth: nothing real is signed unless every switch agrees. */
  private assertLiveAllowed(e: ExecutionRow): void {
    const settings = this.store.getSettings();
    // The engine's own close of token accounts is signed only while the owner's switch for it is on (ADR 0026), on every network.
    if (isAutoClose(e) && !settings.reclaimRent.enabled) throw new PermanentError("The automatic return of rent was switched off: not signed");
    if (e.chain === "mock") return;
    if (!(this.config.allowLive && settings.tradingMode === "live" && e.mode === "live")) {
      throw new PermanentError("Live trading is not enabled");
    }
    // What a person confirmed is signed live only when it was confirmed live. One queued before that was stored can't tell.
    if ((e.kind === "manual_buy" || e.kind === "withdraw" || isClose(e)) && e.params.runMode !== "live") {
      throw new PermanentError("The mode this was confirmed in was not stored, so it is not sent live: start it again");
    }
  }

  /** `again`: called by itself within one step, after it changed what is bought or how much; what an earlier try decided is kept. */
  private async prepareBuy(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, again = false): Promise<Prepared> {
    // A conversion that never got a transaction out (its preparation failed and this is a retry) is the stock's buy again: whether
    // going through the hub still pays is decided anew, never assumed from an earlier quote.
    const stock = conversionFor(e);
    if (stock && e.txs.length === 0 && !again) {
      e = this.saveWithParams(
        e,
        { assetOut: stock },
        { convertFor: undefined, convertVia: undefined, convertDirectOut: undefined, convertExpectedOut: undefined },
      );
    }
    const settings = this.store.getSettings();
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    // A one-time run's buys were confirmed for this batch and go ahead while the strategy itself is off; so do the buys of a
    // final investment the owner chose when closing it.
    const finalInvestment =
      strategy?.lifecycle === "closing" && (this.store.closePlanOf(strategy.id) as { action?: string } | null)?.action === "final_investment";
    if (e.kind === "auto_buy" && (!strategy || !(strategy.enabled || typeof e.params.runId === "string" || finalInvestment)))
      throw new SkipError("Strategy was disabled or deleted");
    const assetOut = e.assetOut!;
    const realFunds = !this.simulatedFunds(e);
    const isTopUp = e.kind === "gas_topup";
    // The daily caps count a buy on the day it spends, whatever day it was planned for.
    this.store.countOnToday(e.id);

    let amountIn = BigInt(e.amountIn);
    let balanceIn: bigint | null = null;
    if (realFunds) ({ amount: amountIn, balance: balanceIn } = await this.clampToBalance(e, wallet, driver, amountIn));

    const usdIn = await this.prices.valueUsd(e.chain, e.assetIn, amountIn).catch(() => null);
    // The rent of a recipient's account this buy already opened (a preparation that landed before it was quoted again) is money
    // the operation has spent: it comes out of what the trade may still spend under the USD caps, so input plus rent stays within them.
    // A gas top-up is not a trade the owner sized, so the per-trade caps leave it alone; it is still money spent, so it counts
    // toward the daily caps like any buy.
    const maxTradeUsd = e.kind === "auto_buy" ? (strategy?.maxTradeUsd ?? null) : null;
    const dailyCapUsd = e.kind === "auto_buy" || isTopUp ? (strategy?.dailyCapUsd ?? null) : null;
    const globalMaxTradeUsd = isTopUp ? null : settings.globalMaxTradeUsd;
    const globalDailyCapUsd = settings.globalDailyCapUsd;
    const capped = [maxTradeUsd, dailyCapUsd, globalMaxTradeUsd, globalDailyCapUsd].some((v) => v !== null);
    const depthCapUsd = await this.liquidityCap(e, strategy, usdIn, driver, wallet);
    if (depthCapUsd !== null && e.params.smallerSlice === true) this.setParams(e, { sliceUsd: depthCapUsd });
    const rentUsd = async (rent: bigint): Promise<number> => {
      if (rent <= 0n) return 0;
      const usd = await this.prices.valueUsd(e.chain, NATIVE, rent).catch(() => null);
      if (usd === null && capped) throw new Error("USD price unavailable; USD limits can't be checked");
      return usd ?? 0;
    };
    const rentPaidUsd = await rentUsd(e.txs.reduce((sum, t) => (t.state === "confirmed" ? sum + BigInt(t.rentNative ?? "0") : sum), 0n));
    // What is already spent is read and this trade's share reserved in one synchronous block (no await between), so buys
    // running in parallel on other wallets can't both pass the same daily cap. The reservation stands in for the stored
    // usd_value of every buy still being sized, and is released when this step ends (step()).
    const sizeTrade = (inAmount: bigint, inUsd: number | null, rent: number) => {
      const sizing = [...this.reserved.keys(), e.id];
      const reservedUsd = (strategyId?: string) =>
        [...this.reserved].reduce((sum, [id, r]) => (id !== e.id && (strategyId === undefined || r.strategyId === strategyId) ? sum + r.usd : sum), 0);
      const room = (cap: number | null) => (cap === null ? null : Math.max(0, cap - rent));
      return applyLimits({
        amountIn: inAmount,
        usdIn: inUsd,
        depositUsd: null, // dust deposits are filtered when the pot is batched
        minDepositUsd: null,
        // Batches already respect minTradeUsd per leg; a leg shrunk by the balance clamp still goes through.
        minTradeUsd: null,
        maxTradeUsd: room(maxTradeUsd),
        dailyCapUsd,
        spentTodayUsd: strategy ? this.store.spentTodayUsd(strategy.id, sizing) + reservedUsd(strategy.id) + rent : 0,
        globalMaxTradeUsd: room(globalMaxTradeUsd),
        globalDailyCapUsd,
        globalSpentTodayUsd: this.store.spentTodayUsd(undefined, sizing) + reservedUsd() + rent,
        liquidityCapUsd: depthCapUsd,
      });
    };
    const limits = sizeTrade(amountIn, usdIn, rentPaidUsd);
    if (!limits.ok) {
      if (limits.retryable) throw new Error(limits.reason);
      // A daily cap that is spent opens again at the next UTC midnight: the strategy waits for it instead of planning the money again.
      if (isPotFunded(e) && /daily cap/i.test(limits.reason))
        this.deferToPot(e, limits.reason, { scope: "strategy", cooldownMs: msToNextUtcDay(), wide: true });
      throw new SkipError(limits.reason);
    }
    // What is left of today's cap can be under the smallest order of the only venue that fills the token: refused there, it would set the
    // token aside. The money waits for the next UTC day instead.
    if (strategy && isPotFunded(e) && limits.usdIn !== null && limits.notes.some((n) => n.endsWith("daily cap"))) {
      const needUsd = cutUnderMinimum({ store: this.store, driver, health: this.health }, strategy, assetOut, limits.usdIn);
      if (needUsd !== null) {
        const why = `The daily cap leaves $${limits.usdIn.toFixed(2)} for today, below the $${needUsd.toFixed(2)} the venue's smallest order needs`;
        this.deferToPot(e, why, { scope: "strategy", cooldownMs: msToNextUtcDay(), wide: true });
      }
    }
    amountIn = limits.amountIn;
    const claim = this.claimed.get(e.id);
    if (claim) claim.amount = amountIn; // never more than what was claimed
    if (limits.usdIn !== null) this.reserved.set(e.id, { usd: limits.usdIn, strategyId: strategy?.id ?? null });

    // The token's risk flags are stored for the owner to read; they never stop a buy. So an old analysis (two to three requests of
    // Jupiter's queue on Solana) is made again after the buys; only the market data a guard below relies on is refreshed first.
    const token = assetOut === NATIVE ? null : await this.catalog.ensure(e.chain, assetOut);
    let checked = token;
    if (token && !token.risk) checked = await this.catalog.analyze(e.chain, assetOut).catch(() => token);
    else if (token?.risk && Date.now() - Date.parse(token.risk.checkedAt) > ANALYSIS_MAX_AGE_MS) {
      this.toAnalyze.set(`${e.chain}:${assetOut}`, { chain: e.chain, asset: assetOut });
      if (!isTopUp && strategy && strategy.minLiquidityUsd !== null) {
        await this.catalog.refreshMarket(e.chain, [assetOut]).catch(() => undefined);
        checked = this.store.getToken(e.chain, assetOut) ?? token;
      }
    }

    const slippageBps = strategy?.slippageBps ?? Number(e.params.slippageBps ?? 100);
    const dex = strategy?.dex ?? (e.params.dex as string | undefined) ?? "auto";
    const vault = this.vaultContext(wallet, driver);
    if (vault && assetOut === NATIVE) throw new SkipError("Gas top-ups don't apply to vault wallets: the operator pays gas");
    if (vault) await this.assertVaultAllows(wallet, vault, e.assetIn, assetOut);
    // A conversion (engine/conversion.ts) keeps what it buys on the wallet for the stock's own buy: nothing goes to the recipient.
    const converting = conversionFor(e);
    let choice: DeliveryChoice = converting
      ? { mode: "none", policy: chooseDelivery(e, wallet, vault !== null).policy }
      : chooseDelivery(e, wallet, vault !== null);
    const outPerNative = await this.outPerNative(e.chain, driver, assetOut);
    const avoid = avoidedVenues(this.store, e.chain, assetOut);
    const base: SwapQuoteRequest = {
      assetIn: e.assetIn,
      assetOut,
      amountIn,
      slippageBps,
      wallet: wallet.address,
      ...(avoid.length > 0 ? { excludeVenues: avoid } : {}),
      ...(outPerNative !== null ? { outPerNative } : {}),
      ...(await this.fairOut(e.chain, driver, e.assetIn, amountIn, assetOut)),
    };
    // The request behind the quote in hand: what a fresh one asks again.
    let ask: SwapQuoteRequest = {
      ...base,
      // A venue whose transactions can't be proven to pay a third party is not offered to a buy that is to be delivered directly.
      ...directAsk(choice.mode, e.toAddress),
      // Vaults only accept V3 routes: every hop is checked against its pool's TWAP on-chain.
      dexes: vault ? V3_DEXES.filter((d) => dex === "auto" || d === dex) : dex === "auto" ? undefined : [dex as SwapQuote["dex"]],
    };
    const maxImpact = strategy?.maxPriceImpactBps ?? Number(e.params.maxPriceImpactBps ?? 500);
    const minLiquidity = isTopUp ? null : (strategy?.minLiquidityUsd ?? null);
    // A conversion the owner confirmed (engine/convert.ts) carries the limits it was confirmed with; a plain manual buy has none of them.
    const confirmed = e.kind === "manual_buy" ? confirmedLimits(e.params) : null;
    // Against what the signed transaction guarantees (minOut), not what the quote hopes for: the owner confirmed a minimum.
    const belowFloor = (q: SwapQuote) => confirmed?.floor !== undefined && q.minOut * confirmed.floor.in < confirmed.floor.out * amountIn;
    // The same checks the preview runs on its quotes (buy-checks.ts): what a preview calls buyable is what gets through here.
    const checkInput = (q: SwapQuote) => ({
      chain: e.chain,
      quote: q,
      usdIn: limits.usdIn,
      token: checked ?? null,
      strategy,
      maxImpactBps: maxImpact,
      minLiquidityUsd: minLiquidity,
      smallChange: e.kind === "auto_buy" && !converting,
      ...(confirmed?.maxPremiumPct !== undefined ? { maxPremiumPct: confirmed.maxPremiumPct } : {}),
    });
    const unpriced = async (q: SwapQuote) =>
      (
        await Promise.all([this.prices.limitValueUsd(e.chain, q.assetIn, q.amountIn), this.prices.limitValueUsd(e.chain, q.assetOut, q.expectedOut)]).catch(
          () => [null],
        )
      ).some((v) => v === null);
    /** Without a price of ours only a better quote shows a bad one: at most the slippage the owner accepts (never over the impact limit) below it. */
    const paysAsMuch = (q: SwapQuote, best: SwapQuote) =>
      q.expectedOut * 10_000n >= best.expectedOut * BigInt(10_000 - Math.min(slippageBps, maxImpact, 10_000));
    const check = async (q: SwapQuote, asked: SwapQuoteRequest = base): Promise<Verdict> => {
      const v = await checkQuote({ prices: this.prices, catalog: this.catalog }, { ...checkInput(q), venuesExcluded: asked.excludeVenues !== undefined });
      // Venues left out, or a DEX the owner (or a vault) is held to: a better route may be out of sight. The comparison only holds back.
      if (!v.ok || !(asked.excludeVenues || asked.dexes) || !(await unpriced(q))) return v;
      const best = await driver.quote({ ...asked, excludeVenues: undefined, dexes: undefined }).catch(() => null);
      if (best && paysAsMuch(q, best)) return v;
      const reason = `${venueOf(q)}'s quote can't be trusted: no price of ours, and it ${best ? "pays less than the best route" : "can't be compared with the best route"}${asked.dexes ? `; only ${asked.dexes.join(", ")} is allowed` : ""}`;
      return {
        ok: false,
        code: "independent_price",
        reason,
        message: `Not bought: ${reason}`,
        hold: { scope: "asset", code: "independent_price", class: "market" },
      };
    };
    /** The quote to buy on: without the venues that failed when what is left fills fairly, else a fresh one of every venue. */
    const fairQuote = async (asked: SwapQuoteRequest): Promise<{ quote: SwapQuote; verdict: Verdict; ask: SwapQuoteRequest }> => {
      if (asked.excludeVenues) {
        const other = await driver.quote(asked).catch(() => null);
        const v = other ? await check(other, asked) : null;
        if (other && v?.ok) return { quote: other, verdict: v, ask: asked };
        delete base.excludeVenues;
        asked = { ...asked, excludeVenues: undefined };
      }
      const q = await driver.quote(asked);
      const verdict = await check(q, asked);
      // An aggregator's answer no price of ours can vouch for: the pools the driver reads itself are taken when they pay as much.
      if (!verdict.ok && q.venue && OFF_CHAIN_EVM_VENUES.has(q.venue) && (await unpriced(q))) {
        const pools = { ...asked, excludeVenues: [...OFF_CHAIN_EVM_VENUES] };
        const own = await driver.quote(pools).catch(() => null);
        const v = own ? await check(own, pools) : null;
        if (own && v?.ok) return { quote: own, verdict: v, ask: pools };
      }
      return { quote: q, verdict, ask: asked };
    };
    const feeLevel = this.feeLevel(e);
    const maxFeePct = strategy?.maxFeePct ?? confirmed?.maxFeePct ?? null;
    const checkFees = realFunds && (e.kind === "auto_buy" || e.kind === "manual_buy") && maxFeePct !== null && limits.usdIn !== null;
    // Solana's fee estimate takes two of Jupiter's paced requests when its 30 s are over: made now, it doesn't age the quote it is held against.
    // One about to run out is renewed too, or it would run out while the quote is asked for.
    if (checkFees && driver.kind === "solana") await driver.estimateSwapFee(feeLevel, { freshForMs: 10_000 }).catch(() => undefined);
    const first = await fairQuote(ask);
    let { quote, verdict } = first;
    ask = first.ask;
    // A stock that only a venue left out of direct delivery fills well (Solana: JupiterZ) is bought to the wallet and sent on, where the
    // strategy allows forwarding: the venue's quote already had to beat the direct route by its margin, or the direct one is refused.
    if (choice.mode === "direct" && choice.policy === "direct_or_forward" && checked?.assetClass === "stock" && driver.directSkipsVenues?.()) {
      const walletAsk = { ...base, directDelivery: false, pinned: quote };
      const toWallet = await driver.quote(walletAsk).catch(() => null);
      if (toWallet && (venueOf(toWallet) !== venueOf(quote) || !verdict.ok)) {
        const walletVerdict = await check(toWallet);
        if (walletVerdict.ok) {
          this.bus.logThrottled(
            `venue-forward:${e.chain}:${assetOut}`,
            24 * 3_600_000,
            "info",
            "executor.venue_forward",
            `${checked.symbol}: ${toWallet.route ?? toWallet.dex} pays better than any route that pays ${shortAddress(e.toAddress ?? "")} directly; buying to the wallet and forwarding`,
            { executionId: e.id, strategyId: e.strategyId },
          );
          quote = toWallet;
          ask = walletAsk;
          verdict = walletVerdict;
          choice = { mode: "forward", policy: choice.policy };
        }
      }
    }
    // A stock whose pinned route was refused by a check may still be filled by a venue that pays less than the owner's margin more:
    // with no buy as the alternative, any better quote of the venue will do. Bought to the wallet (the venue can't pay a third party).
    if (!verdict.ok && checked?.assetClass === "stock" && choice.mode !== "direct" && driver.directSkipsVenues?.()) {
      const anyAsk = { ...base, directDelivery: false, venueMarginBps: 0, pinned: quote };
      const anyBetter = await driver.quote(anyAsk).catch(() => null);
      if (anyBetter && venueOf(anyBetter) !== venueOf(quote)) {
        const venueVerdict = await check(anyBetter);
        if (venueVerdict.ok) {
          quote = anyBetter;
          ask = anyAsk;
          verdict = venueVerdict;
        }
      }
    }
    // A strategy that never forwards (direct_or_defer) can't use a venue that can't pay its recipient. When only that venue fills the
    // stock fairly, the refusal says so and what would buy it; the hold applies to such strategies only (asset-health.ts venue_only).
    if (!verdict.ok && checked?.assetClass === "stock" && choice.mode === "direct" && choice.policy === "direct_or_defer" && driver.directSkipsVenues?.()) {
      const toWallet = await driver.quote({ ...base, directDelivery: false, venueMarginBps: 0, pinned: quote }).catch(() => null);
      if (toWallet && venueOf(toWallet) !== venueOf(quote) && (await check(toWallet)).ok) {
        const reason = `only ${toWallet.route ?? toWallet.dex} fills ${checked.symbol} within the limits, and it can't pay ${shortAddress(e.toAddress ?? "")} directly; this strategy never forwards (delivery direct_or_defer): switch its delivery to "direct, else forward" to buy it now`;
        verdict = {
          ok: false,
          code: "venue_only",
          reason,
          message: `Not bought: ${reason}`,
          hold: { scope: "asset", code: "venue_only", class: "market" },
        };
      }
    }
    // A stock that a venue quotes better from the hub asset (Solana: USDC through JupiterZ) is bought through it: this buy becomes the
    // conversion, and the stock is bought from what it receives (engine/conversion.ts). Nothing is signed before it is prepared again.
    const through = await this.throughHub(e, driver, {
      strategy,
      token: checked ?? null,
      direct: quote,
      directOk: verdict.ok,
      amountIn,
      usdIn: limits.usdIn,
      slippageBps,
      wallet: wallet.address,
      choice,
      vault: vault !== null,
      maxImpactBps: maxImpact,
      minLiquidityUsd: minLiquidity,
    });
    if (through) {
      if (this.sharing.has(e.id)) {
        // What it buys is another buy's input: it goes on once the batch in flight is over, and is quoted anew then.
        this.setParams(e, { runAlone: true });
        throw new WaitForWalletError();
      }
      const turned = this.saveWithParams(
        e,
        { assetOut: through.hub },
        {
          convertFor: assetOut,
          legToken: typeof e.params.legToken === "string" ? e.params.legToken : assetOut,
          convertVia: through.via,
          convertDirectOut: quote.expectedOut.toString(),
          convertExpectedOut: through.expectedOut.toString(),
        },
      );
      this.reserved.delete(e.id);
      this.bus.logThrottled(
        `convert:${e.chain}:${assetOut}`,
        24 * 3_600_000,
        "info",
        "executor.convert",
        `${checked?.symbol ?? shortAddress(assetOut)}: buying through ${through.hubSymbol} (${through.via}) ${through.why}`,
        { executionId: e.id, strategyId: e.strategyId },
      );
      return this.prepareBuy(turned, wallet, driver, true);
    }
    // Too much for the pool right now: the next proven size down is asked about at once (ADR 0008), one time per buy.
    if (!verdict.ok && (verdict.code === "price_impact" || verdict.code === "independent_price") && e.params.smallerSlice !== true) {
      const smaller = { ...e, params: { ...e.params, smallerSlice: true } };
      const slice = await this.liquidityCap(smaller, strategy, limits.usdIn, driver, wallet);
      if (slice !== null) {
        this.setParams(e, { smallerSlice: true, sliceUsd: slice });
        this.reserved.delete(e.id);
        return this.prepareBuy(smaller, wallet, driver, true);
      }
    }
    this.applyVerdict(e, strategy, verdict);
    // A conversion's confirmed fee share and stock premium are judged in dollars: when the buy can't be valued they can't be checked,
    // and a limit the owner confirmed is never waived for that (a strategy's own buys keep the older rule: the other checks decide).
    if (confirmed && limits.usdIn === null && (confirmed.maxFeePct !== undefined || confirmed.maxPremiumPct !== undefined)) {
      throw new SkipError("Not bought: the conversion can't be valued in dollars right now, so its confirmed fee and premium limits can't be checked");
    }
    if (belowFloor(quote)) {
      throw new SkipError(
        `Not bought: the price moved below what the owner confirmed (at least ${quote.minOut} out for ${amountIn} in, less than the confirmed bound)`,
      );
    }

    // A simulated deposit has no funds behind it; aggregators (Jupiter) refuse to build a tx for an
    // empty wallet, and there is nothing to simulate anyway — the quote is the paper result.
    // The first look leaves the approval out: whether this buy sends one is only known once it is built, from the allowance read then.
    const guardFees = (op: BuyOperation, approves = false) =>
      this.guardFees(e, strategy, driver, {
        ...op,
        usdIn: limits.usdIn!,
        maxFeePct: maxFeePct!,
        approves,
        gas: quote.swapGas,
        // A fill its maker pays for: the swap costs the wallet nothing, whatever a swap of ours would (SwapQuote.networkFee).
        ...(quote.networkFee !== undefined ? { swapFee: quote.networkFee } : {}),
      });
    // A forward sends the output on after the buy: its fee is part of what the strategy's limit covers (as the planner counted it).
    // A conversion pays for itself and for the stock's buy that follows (and its forward, where the strategy forwards): one operation.
    let operation: BuyOperation =
      converting && strategy ? { swaps: 2, transfers: plannedTransfers(strategy.destination) } : choice.mode === "forward" ? { transfers: 1 } : {};
    // Before the check: a route too dear for this buy is what the next plan has to know.
    this.noteRoute(e, driver, quote, choice.mode);
    if (checkFees) await guardFees(operation);

    const refresh = async (asked = ask) => {
      if (!realFunds || Date.now() - quote.quotedAt <= FRESH_QUOTE_MS) return;
      // No answer now: the quote in hand is still inside the driver's own age limit, or refused by it.
      const again = await fairQuote(asked).catch(() => null);
      if (again) {
        const fresh = again.quote;
        ask = again.ask;
        this.applyVerdict(e, strategy, again.verdict);
        if (belowFloor(fresh))
          throw new SkipError(`Not bought: the price moved below what the owner confirmed (at least ${fresh.minOut} out for ${amountIn} in)`);
        quote = fresh;
      }
      // What a refusal of this swap would leave out of the next quote (swap-retry.ts): kept before the build, which may be what refuses.
      this.noteQuote(e, driver, quote);
    };
    this.noteQuote(e, driver, quote);
    await refresh();

    let delivery: DeliveryMode = choice.mode;
    if (delivery === "direct") this.assertRecipientAllowed(e, strategy);
    let txs: PreparedTx[] = [];
    const build: SwapBuildOptions = { feeLevel };
    // A vault approves inside its own swap; a custodial wallet's approval is shared by its buys of the token (allowanceTarget).
    if (balanceIn !== null && !vault && e.assetIn !== NATIVE) build.allowance = this.allowanceTarget(e, amountIn, balanceIn);
    if (realFunds) {
      if (vault) txs = await vault.support.buildSwap(quote, wallet.address, vault.operator);
      else if (delivery === "direct") {
        try {
          const route = await buildDirectRoute(driver, quote, {
            wallet: wallet.address,
            recipient: e.toAddress!,
            fee: build,
            pinned: dex !== "auto",
            quoteRequest: base,
            // A tokenized stock keeps its premium and market-hours checks on the first quote only: no second route for it.
            accept: async (alt) =>
              checked?.assetClass !== "stock" && !belowFloor(alt) && (paysAsMuch(alt, quote) || !(await unpriced(alt))) && (await check(alt)).ok,
          });
          txs = this.noteDirect(e, route.txs);
          if (route.quote !== quote) {
            this.bus.log(
              "info",
              "executor.direct_v2",
              `${quote.dex} can't pay ${shortAddress(e.toAddress!)} directly; buying through ${route.quote.dex} instead`,
              { executionId: e.id, strategyId: e.strategyId },
            );
            quote = route.quote;
            this.noteQuote(e, driver, quote);
          }
        } catch (err) {
          if (!(err instanceof DirectUnsupportedError)) throw err;
          delivery = this.directFallback(e, strategy, choice.policy, err.reason);
          // The refused direct build took its own requests: the quote is older by them. Asked again for the wallet, it names no recipient.
          await refresh(forWallet(ask));
          txs = await driver.buildSwap(quote, wallet.address, wallet.address, build);
          // The fallback adds a transfer the direct route would not have had: the strategy's fee limit covers the whole operation.
          operation = { transfers: 1 };
          if (checkFees) await guardFees(operation);
        }
      } else txs = await driver.buildSwap(quote, wallet.address, wallet.address, build);
    }
    this.assertRecipients(e, wallet, txs, delivery);
    // It turned out to send an approval of its own (one of an earlier try is among the fees paid).
    if (checkFees && approvalCovered(e, driver) && txs.some(isApproval)) await guardFees({ ...operation, approvals: txs.filter(setsAllowance).length }, true);
    // Preparation steps (a token account opened for the recipient) are part of the operation too. Their rent is a deposit that stays on
    // the account, so it is not part of the fee share above, but it is spent: it has to fit under the same USD caps as the trade.
    const rentNative = txs.reduce((sum, t) => sum + BigInt(t.costs?.rentNative ?? "0"), 0n);
    if (rentNative > 0n && !isTopUp) {
      const rentNowUsd = await rentUsd(rentNative);
      // Only the rent has to fit now; once the account exists the buy is quoted again and sized with this rent already taken out.
      const fit = sizeTrade(amountIn, limits.usdIn, rentPaidUsd + rentNowUsd);
      const claimedUsd = this.reserved.get(e.id);
      if (fit.ok && claimedUsd) claimedUsd.usd = (limits.usdIn ?? 0) + rentNowUsd;
      if (!fit.ok) {
        const why = `the recipient's token account needs ~$${rentNowUsd.toFixed(2)} of rent, which doesn't fit the spending limits (${fit.reason})`;
        if (e.kind === "auto_buy" && strategy) this.deferToPot(e, why, { scope: "strategy", cooldownMs: 30 * 60_000 });
        throw new SkipError(`Not bought: ${why}`);
      }
    }
    // A slice cut to the token's depth: the rest comes back kept for the token on confirmation, and the next slice waits once this one
    // is sent (startSlicePause). A buy that is never sent leaves no pause behind.
    if (strategy && depthCapUsd !== null && limits.notes.some((n) => n.endsWith("by measured liquidity"))) {
      this.setParams(e, { slicedToken: typeof e.params.legToken === "string" ? e.params.legToken : assetOut });
    }
    if (limits.notes.length) this.bus.log("info", "executor.limits", limits.notes.join("; "), { executionId: e.id });
    return {
      txs,
      patch: {
        amountIn: amountIn.toString(),
        expectedOut: quote.expectedOut.toString(),
        minOut: quote.minOut.toString(),
        dex: quote.dex,
        // A conversion says what it is for: "USDT → USDC via …; then USDC → Vx via JupiterZ".
        route: converting && typeof e.params.convertVia === "string" ? `${quote.route ?? quote.dex}; then ${e.params.convertVia}` : quote.route,
        priceImpactBps: quote.priceImpactBps,
        usdValue: limits.usdIn,
        quote: serialize(quote),
        delivery,
      },
    };
  }

  /**
   * Whether a stock buy goes through the chain's hub asset (engine/conversion.ts): only an automatic buy of pot money for a strategy,
   * a tokenized stock, a custodial wallet and a chain whose venue quotes stocks from a hub. The route through the hub has to pass every
   * check the stock's buy will face (premium, impact, the aggregator check, the pool) and the conversion its own, and then either pay
   * more than the direct route by the venue's margin or be the only one of the two that passes. Quotes only: nothing is recorded,
   * no token is set aside from here. A strategy that never forwards (direct_or_defer) keeps the direct route: the stock's buy from the
   * hub is made to the wallet and sent on.
   */
  private async throughHub(
    e: ExecutionRow,
    driver: ChainDriver,
    c: {
      strategy: StrategyRow | null;
      token: Awaited<ReturnType<TokenCatalog["ensure"]>> | null;
      direct: SwapQuote;
      directOk: boolean;
      amountIn: bigint;
      usdIn: number | null;
      slippageBps: number;
      wallet: string;
      choice: DeliveryChoice;
      vault: boolean;
      maxImpactBps: number;
      minLiquidityUsd: number | null;
    },
  ): Promise<{ hub: string; hubSymbol: string; via: string; expectedOut: bigint; why: string } | null> {
    if (e.kind !== "auto_buy" || !isPotFunded(e) || !c.strategy || conversionFor(e) || c.vault) return null;
    if (c.token?.assetClass !== "stock" || !e.assetOut) return null;
    if (c.choice.policy === "direct_or_defer" && c.choice.mode === "direct") return null;
    const hub = driver.stockHub?.(e.assetIn) ?? null;
    if (!hub || hub.asset === e.assetOut) return null;
    // A direct route that passes and already pays about what it is worth can't be beaten by the margin: no more quotes for it.
    if (c.directOk && c.usdIn !== null) {
      const outUsd = await this.prices.valueUsd(e.chain, e.assetOut, c.direct.expectedOut).catch(() => null);
      if (outUsd !== null && outUsd >= c.usdIn * (1 - hub.minAdvantageBps / 10_000)) return null;
    }
    const deps = { prices: this.prices, catalog: this.catalog };
    try {
      const toHub = await driver.quote({
        assetIn: e.assetIn,
        assetOut: hub.asset,
        amountIn: c.amountIn,
        slippageBps: c.slippageBps,
        wallet: c.wallet,
        directDelivery: false,
        ...(await this.fairOut(e.chain, driver, e.assetIn, c.amountIn, hub.asset)),
      });
      const fromHub = await driver.quote({
        assetIn: hub.asset,
        assetOut: e.assetOut,
        amountIn: toHub.expectedOut,
        slippageBps: c.slippageBps,
        wallet: c.wallet,
        directDelivery: false,
      });
      const stockCheck = await checkQuote(deps, {
        chain: e.chain,
        quote: fromHub,
        usdIn: c.usdIn,
        token: c.token,
        strategy: c.strategy,
        maxImpactBps: c.maxImpactBps,
        minLiquidityUsd: c.minLiquidityUsd,
        smallChange: true,
      });
      if (!stockCheck.ok) return null;
      const better = beatsBy(fromHub.expectedOut, c.direct.expectedOut, hub.minAdvantageBps);
      if (c.directOk && !better) return null;
      const hubToken = await this.catalog.ensure(e.chain, hub.asset).catch(() => null);
      const conversionCheck = await checkQuote(deps, {
        chain: e.chain,
        quote: toHub,
        usdIn: c.usdIn,
        token: hubToken,
        strategy: c.strategy,
        maxImpactBps: c.maxImpactBps,
        minLiquidityUsd: null,
      });
      if (!conversionCheck.ok) return null;
      const hubSymbol = hubToken?.symbol ?? shortAddress(hub.asset);
      const pct = (a: bigint, b: bigint) => (b > 0n ? Number(((a - b) * 10_000n) / b) / 100 : 0);
      return {
        hub: hub.asset,
        hubSymbol,
        via: fromHub.route ?? fromHub.dex,
        expectedOut: fromHub.expectedOut,
        why: c.directOk
          ? `(${pct(fromHub.expectedOut, c.direct.expectedOut).toFixed(2)}% more than the direct route)`
          : `(the direct route is refused: ${c.direct.route ?? c.direct.dex})`,
      };
    } catch {
      // Either step can't be quoted now: the direct route decides, as without a hub.
      return null;
    }
  }

  /**
   * What the router's allowance must cover before this buy may use it without approving: its own amount and that of every other
   * open buy of the wallet from the same token, at most what the wallet holds. An allowance belongs to the wallet and the router,
   * not to one buy, so an approval of the buy's own amount alone could be spent by another buy before its swap lands (and the
   * swap would revert, its approval paid for nothing). Approving the total once also spares the other buys their approvals.
   * A leg waiting for the US session and money that only exists in a test are left out: they approve for themselves if they run.
   */
  private allowanceTarget(e: ExecutionRow, amountIn: bigint, balance: bigint): bigint {
    const now = Date.now();
    let total = amountIn;
    for (const o of this.store.openBuysFrom(e.walletId, e.assetIn, e.id)) {
      if ((o.notBefore !== null && Date.parse(o.notBefore) > now) || this.simulatedFunds(o)) continue;
      total += BigInt(o.amountIn);
    }
    if (total <= balance) return total;
    return balance > amountIn ? balance : amountIn;
  }

  /**
   * The route can't pay the recipient directly. The owner's policy decides, and it holds on every retry (nothing here depends on
   * earlier attempts): direct_or_forward buys to the wallet and sends on afterwards; direct_or_defer never forwards, so an
   * automatic buy goes back to the pot with the reason and a manual one is refused. Nothing has been signed at this point.
   */
  private directFallback(e: ExecutionRow, strategy: StrategyRow | null, policy: string, reason: string): DeliveryMode {
    const to = shortAddress(e.toAddress ?? "");
    if (policy === "direct_or_forward") {
      this.bus.log(
        "info",
        "executor.direct_fallback",
        `Direct delivery to ${to} isn't available on this route (${reason}); buying to the wallet and forwarding`,
        { executionId: e.id, strategyId: e.strategyId },
      );
      this.noteForwarded(e);
      return "forward";
    }
    const why = `direct delivery to ${to} isn't available on this route (${reason}) and this strategy doesn't allow buying first and sending on`;
    if (e.kind === "auto_buy" && strategy) this.deferToPot(e, why, { scope: "strategy", cooldownMs: 30 * 60_000 });
    throw new SkipError(`Not bought: ${why}`);
  }

  /**
   * Where this execution may pay: the owner's address book, and for what the owner asked for themselves (a withdrawal, a manual buy
   * and the forward that follows it) one of their own wallets too. The routes check the same before anything is queued.
   */
  private recipientAllowed(e: ExecutionRow): boolean {
    if (!e.toAddress) return false;
    if (e.kind === "withdraw" && e.params.confirmedTo === e.toAddress) return true;
    const asked = e.kind === "withdraw" || e.kind === "manual_buy" || (e.kind === "forward" && this.store.buyBehind(e)?.kind === "manual_buy");
    return asked ? isAllowedTransferDestination(this.store, e.chain, e.toAddress) : inAddressBook(this.store, e.chain, e.toAddress);
  }

  /** Whether what is signed for this execution would pay somebody the owner no longer allows. */
  private recipientRemoved(e: ExecutionRow): boolean {
    return e.toAddress !== null && (isTransfer(e) || e.delivery === "direct") && !this.recipientAllowed(e);
  }

  /** The address book is the owner's allowlist: a recipient taken out of it since the buy was planned receives nothing. */
  private assertRecipientAllowed(e: ExecutionRow, strategy: StrategyRow | null): void {
    if (!e.toAddress || this.recipientAllowed(e)) return;
    const why = `the recipient ${shortAddress(e.toAddress)} is no longer in the address book`;
    if (e.kind === "auto_buy" && strategy) this.deferToPot(e, why, { scope: "strategy", cooldownMs: 30 * 60_000 });
    throw new PermanentError(`Not bought: ${why}`);
  }

  /**
   * A swap that declares who it pays must pay the one chosen here: the wallet, or the recipient of a direct delivery. A direct
   * swap has to declare it: one that says nothing can't be checked against the address book, so it is never signed.
   */
  private assertRecipients(e: ExecutionRow, wallet: WalletRow, txs: PreparedTx[], delivery: DeliveryMode): void {
    const expected = delivery === "direct" ? e.toAddress! : wallet.address;
    for (const t of txs) {
      if (t.label !== "swap") continue;
      if (t.recipient === undefined) {
        if (delivery === "direct") throw new PermanentError(`The swap doesn't say who it pays, and it was planned to pay ${expected}; not signing`);
        continue;
      }
      if (!sameAddress(e.chain, t.recipient, expected)) throw new PermanentError(`The swap would pay ${t.recipient}, not ${expected}; not signing`);
    }
  }

  /**
   * Acts on a check's verdict: a refused automatic buy goes back to the pot with its hold (DeferError); any other refused buy is
   * skipped with the message. A stock's reference price is kept with the buy either way.
   */
  private applyVerdict(e: ExecutionRow, strategy: StrategyRow | null, v: Verdict): void {
    if (v.reference) this.setParams(e, { reference: v.reference });
    if (v.ok) return;
    this.noteError(e, { limitHit: v.limitHit });
    if (e.kind === "auto_buy" && strategy) this.deferToPot(e, v.reason, v.hold);
    throw new SkipError(v.message);
  }

  /**
   * Holds the buy to its fee limit: the owner's share of it, or its part of the batch's fee budget. `approves`: it sends an approval of
   * its own. A vault's swaps always do, inside themselves. The gas of a buy whose approval landed is not weighed (guardBuiltGas).
   */
  private async guardFees(e: ExecutionRow, strategy: StrategyRow | null, driver: ChainDriver, i: FeeGuard): Promise<void> {
    const verdict = await this.feeVerdict(e, strategy, driver, i);
    if (i.approves && !verdict.ok && verdict.code === "fee_limit") this.waitForApproval(e, strategy);
    this.applyVerdict(e, strategy, verdict);
  }

  /** The buy's network fee against its limit (checkFee), with what the strategy's swaps were built to pay lately. */
  private feeVerdict(e: ExecutionRow, strategy: StrategyRow | null, driver: ChainDriver, i: FeeGuard): ReturnType<typeof checkFee> {
    const vault = this.store.getWallet(e.walletId)?.keySource === "contract";
    const allowanceUsd = e.kind === "auto_buy" && typeof e.params.feeAllowanceUsd === "number" ? e.params.feeAllowanceUsd : undefined;
    return checkFee(
      { prices: this.prices },
      {
        chain: e.chain,
        driver,
        level: this.feeLevel(e),
        assetIn: e.assetIn,
        assetOut: e.assetOut!,
        vault,
        ...(i.transfers !== undefined ? { transfers: i.transfers } : {}),
        ...(i.swaps !== undefined ? { swaps: i.swaps } : {}),
        // A share of the batch's budget is the same for every buy, whatever its route: the gas of one is not weighed there.
        ...(i.gas !== undefined && !vault && allowanceUsd === undefined && !approvalLanded(e) ? { gas: i.gas } : {}),
        approved: approvalCovered(e, driver) && !vault && !i.approves,
        ...(strategy ? { seen: this.store.seenSwapFees(strategy.id, e.walletId) } : {}),
        ...(i.swapFee !== undefined ? { swapFee: i.swapFee } : {}),
        ...(i.approves && !vault && i.approvals !== undefined ? { approvals: i.approvals } : {}),
        paid: BigInt(e.feeNative ?? "0"),
        maxFeePct: i.maxFeePct,
        usdIn: i.usdIn,
        // A leg that turns out to need an approval of its own waits for the one it was planned with: that is a wait, not small change.
        smallChange: e.kind === "auto_buy" && !i.approves,
        ...(allowanceUsd !== undefined ? { allowanceUsd } : {}),
      },
    );
  }

  /**
   * The fee limit held to the transaction that is about to be signed, where it names its whole fee (Solana: SimulationResult.exactFee):
   * the built swap's own fee takes the place of the estimate the buy was planned and first checked with, which is read on another route.
   * The fee is kept on the buy for the next plan (Store.seenSwapFees). Over the limit, the swap is built once more a little later (the fee
   * market's reading swings between two calls); over it again, the buy goes back to the pot and the plan remembers the fee that refused
   * it, so the same buy is not planned again at once. Nothing is signed either way.
   */
  private async guardBuiltFee(e: ExecutionRow, driver: ChainDriver, tx: PreparedTx, sim: SimulationResult): Promise<void> {
    if (sim.exactFee === undefined || tx.label !== "swap" || isTransfer(e) || (e.kind !== "auto_buy" && e.kind !== "manual_buy")) return;
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    const maxFeePct = strategy?.maxFeePct ?? confirmedLimits(e.params)?.maxFeePct ?? null;
    if (maxFeePct === null || e.usdValue === null) return;
    // A fill its maker pays for says nothing of what a swap costs: it is checked, and not remembered.
    const built = sim.exactFee > 0n ? { fee: sim.exactFee.toString(), level: this.feeLevel(e), at: Date.now() } : null;
    if (built) this.setParams(e, { builtFee: built });
    const sends: BuyOperation =
      conversionFor(e) && strategy ? { swaps: 2, transfers: plannedTransfers(strategy.destination) } : e.delivery === "forward" ? { transfers: 1 } : {};
    const verdict = await this.feeVerdict(e, strategy, driver, {
      ...sends,
      usdIn: e.usdValue,
      maxFeePct,
      approves: false,
      gas: undefined,
      swapFee: sim.exactFee,
    });
    if (!verdict.ok && verdict.code === "fee_limit" && built) {
      if (this.store.getExecution(e.id)!.params.feeRebuilt !== true) {
        this.setParams(e, { feeRebuilt: true, builtFee: undefined });
        throw new WaitForWalletError("The swap as built pays more than this buy's fee limit allows; building it once more", FEE_REBUILD_WAIT_MS);
      }
      this.setParams(e, { builtFee: { ...built, refused: true } });
    }
    this.applyVerdict(e, strategy, verdict);
  }

  /**
   * A buy that can't pay an approval of its own was planned on another one's: while a buy of its batch through the same router, planned
   * before it, still has to send that approval (it is tried again after a failed quote, say), it waits behind that one. With none left, or
   * after APPROVAL_WAIT_WINDOW_MS, the caller refuses it and its money goes back to the pot. Only what is ahead is waited for, so no two
   * buys wait for each other.
   */
  private waitForApproval(e: ExecutionRow, strategy: StrategyRow | null): void {
    if (e.kind !== "auto_buy" || !e.batchId || !strategy) return;
    const now = Date.now();
    const params = this.store.getExecution(e.id)!.params;
    const since = typeof params.approvalWaitSince === "number" ? params.approvalWaitSince : now;
    if (now - since > APPROVAL_WAIT_WINDOW_MS) return;
    const router = swapRouteOf(params)?.router;
    const last = this.store.lastSwapRoutes(strategy.id, e.walletId);
    const routerOf = (o: ExecutionRow) => (swapRouteOf(o.params) ?? last.get(o.assetOut!))?.router ?? (strategy.dex === "auto" ? undefined : router);
    const payer = this.store
      .openBuysAhead(e)
      .find((o) => !approvalLanded(o) && (o.notBefore === null || Date.parse(o.notBefore) <= now) && router !== undefined && routerOf(o) === router);
    if (!payer) return;
    this.setParams(e, { approvalWaitSince: since });
    throw new WaitForWalletError("Waiting for the approval another buy of this batch sends first", Math.max(APPROVAL_WAIT_MS, payer.nextAttemptAt - now));
  }

  /** The venues of the quote (what a refusal leaves out of the next one, swap-retry.ts) and its route. */
  private noteQuote(e: ExecutionRow, driver: ChainDriver, quote: SwapQuote): void {
    this.setParams(e, { venues: quote.venues ?? [venueOf(quote)] });
    this.noteRoute(e, driver, quote);
  }

  /** The route of the quote, for the next plan (Store.lastSwapRoutes). */
  private noteRoute(e: ExecutionRow, driver: ChainDriver, quote: SwapQuote, mode?: DeliveryMode): void {
    if (!driver.sharesApprovals) return;
    // A forward is known when it is chosen. A direct delivery only once its swap is built (noteDirect) or has fallen back (noteForwarded):
    // until then, and through a quote asked again, the buy keeps what it knew.
    const known = () => swapRouteOf(this.store.getExecution(e.id)!.params)?.delivery;
    const delivery = mode === "forward" ? mode : mode === "direct" || mode === undefined ? known() : undefined;
    const route: SwapRoute = {
      router: venueOf(quote),
      ...(quote.swapGas !== undefined ? { gas: Number(quote.swapGas) } : {}),
      ...(delivery ? { delivery } : {}),
    };
    this.setParams(e, { swapRoute: route });
  }

  /** The swap that pays the recipient itself is built: the next plan leaves the send out (Store.lastSwapRoutes). Returns `txs`. */
  private noteDirect(e: ExecutionRow, txs: PreparedTx[]): PreparedTx[] {
    const route = swapRouteOf(this.store.getExecution(e.id)!.params);
    if (route) this.setParams(e, { swapRoute: { ...route, delivery: "direct" } });
    return txs;
  }

  /** A buy planned to be paid to the recipient is sent on after all: the next plan counts the send (Store.lastSwapRoutes). */
  private noteForwarded(e: ExecutionRow): void {
    const route = swapRouteOf(this.store.getExecution(e.id)!.params);
    if (route) this.setParams(e, { swapRoute: { ...route, delivery: "forward" } });
  }

  /**
   * The fee check again, before anything is signed, with the gas the built swap was simulated at when that is more than its quote told:
   * less never lowers the fee. A swap that follows its own approval goes on (that fee is paid either way, and a restart in between changes
   * nothing: the approval is in its transactions); the next plan knows its gas.
   */
  private async guardBuiltGas(e: ExecutionRow, driver: ChainDriver, tx: PreparedTx, sim: SimulationResult): Promise<void> {
    const route = swapRouteOf(e.params);
    if (!route || tx.label !== "swap" || tx.from !== undefined || sim.gas === undefined) return;
    const gas = Math.max(Number(sim.gas), route.gas ?? 0);
    if (gas !== route.gas) this.setParams(e, { swapRoute: { ...route, gas } });
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    const maxFeePct = strategy?.maxFeePct ?? confirmedLimits(e.params)?.maxFeePct ?? null;
    if (approvalLanded(e) || maxFeePct === null || e.usdValue === null || (e.kind !== "auto_buy" && e.kind !== "manual_buy")) return;
    const sends = e.delivery === "forward" ? { transfers: 1 } : {};
    await this.guardFees(e, strategy, driver, { ...sends, usdIn: e.usdValue, maxFeePct, approves: false, gas: BigInt(gas) });
  }

  /**
   * Gives the leg's money back to the strategy's pot and sets aside what has to wait: the token (the rest of the basket goes on),
   * or the whole strategy. The money moves in the same transaction as the buy's final status (handleError, finish), never before:
   * a stop in between would leave the money in the pot and the buy runnable, and both would be spent.
   */
  private deferToPot(_e: ExecutionRow, reason: string, hold: Hold): never {
    throw new DeferError(reason, hold);
  }

  private async prepareTransfer(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver): Promise<Prepared> {
    if (!e.toAddress || !driver.isValidAddress(e.toAddress)) throw new PermanentError("Invalid destination address");
    // Defense in depth: the API already enforces this, but nothing leaves without the owner's allowlist.
    // Strategy forwards go only to the owner's address book; what the owner asked for (a withdrawal, a manual buy and its forward) may also go to their own wallets.
    if (!this.recipientAllowed(e)) throw new PermanentError(`Destination ${e.toAddress} is not in the address book`);
    const vault = this.vaultContext(wallet, driver);
    let amount = BigInt(e.amountIn);
    // A withdrawal of the chain's coin pays its network fee out of the same balance (a vault's operator pays its own).
    const paysOwnFee = e.kind === "withdraw" && e.assetIn === NATIVE && !vault;
    // On paper too when the coin is real, so the record says what live would send.
    if (e.mode === "live" || e.chain === "mock" || (paysOwnFee && !this.simulatedFunds(e))) {
      if (paysOwnFee && isOwnersSend(e) && !committedOf(e)) return this.transferOf(e, wallet, driver, await this.coinOfSend(e, wallet, driver));
      const balance = await driver.getBalance(wallet.address, e.assetIn, this.readAt(wallet.id, driver));
      if (balance < amount && !(e.kind === "forward" && e.assetIn === NATIVE && !vault))
        throw new PermanentError(`Balance ${balance} is below the transfer amount ${amount}`);
      // A transfer of bought coin never pays out of the gas reserve (a vault's operator pays gas, so its coin is all spendable).
      if (e.kind === "forward" && e.assetIn === NATIVE && !vault) amount = await this.roomForCoin(e, wallet, driver, balance);
      if (paysOwnFee) amount = await this.besideItsFee(e, wallet, driver, balance, amount);
      await this.assertRentCovered(e, wallet, driver);
    }
    return this.transferOf(e, wallet, driver, amount);
  }

  /** Asked for (nearly) all of the coin, a withdrawal sends the balance minus the fee instead of a transfer that can't pay for itself. */
  private async besideItsFee(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, balance: bigint, amount: bigint): Promise<bigint> {
    const { reserve } = await nativeFeeReserve(driver, wallet.address, e.toAddress!, this.feeLevel(e)); // prepareTransfer checked it
    if (balance <= reserve) throw underFee(e.chain, balance, reserve);
    if (amount <= balance - reserve) return amount;
    // Money taken from strategies' credits is all of it or none: sending less would leave the rest out of every pot.
    if (committedOf(e)) throw new PermanentError("The wallet can't pay this withdrawal's network fee beside its full amount; nothing was sent");
    this.setParams(e, { note: "Sent balance minus the network fee" });
    return balance - reserve;
  }

  /**
   * The recipient's token account is looked at again: without one the transfer costs a rent, and nobody set that apart if the account was
   * there when the withdrawal was queued. Only coin that is nobody's pays it, or strategies would be owed more than the wallet holds (ADR 0006).
   */
  private async assertRentCovered(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver): Promise<void> {
    if (e.kind !== "withdraw" || e.assetIn === NATIVE || !driver.accountSetupCost) return;
    const before = this.coinSpokenFor(e);
    const [token, coin] = await driver.transferFacts(wallet.address, e.toAddress!, [e.assetIn, NATIVE], this.feeLevel(e), this.readLanded(wallet.id));
    if (!token || !coin || token.rent === 0n) return;
    const beyond = token.fee + token.rent - feeReserveOfRow(e);
    const free = this.freeCoin(e, coin.balance, before);
    if (beyond <= free) return;
    const text = (v: bigint) => coinText(this.store, e.chain, NATIVE, v);
    throw new PermanentError(
      `The recipient has no account for this token, and the free coin (${text(free)}) is not enough for this transfer to open one (${text(beyond)}); nothing was sent`,
    );
  }

  /** The coin of the wallet that is a pot's or kept for anything queued, but for what a send of all the free coin can do with less of (coinOfSend). */
  private coinSpokenFor(e: ExecutionRow): bigint {
    return (walletClaims(this.store, e.walletId).get(NATIVE) ?? 0n) - elasticCoin(this.store, e);
  }

  /** What is nobody's of a balance read between now and `before` (coinSpokenFor): what was booked meanwhile counts on both sides. */
  private freeCoin(e: ExecutionRow, balance: bigint, before: bigint): bigint {
    const after = this.coinSpokenFor(e);
    const free = balance - (before > after ? before : after);
    return free > 0n ? free : 0n;
  }

  private async transferOf(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, amount: bigint): Promise<Prepared> {
    const to = e.toAddress!; // prepareTransfer checked it
    const vault = this.vaultContext(wallet, driver);
    const txs = vault
      ? await vault.support.buildForward(wallet.address, vault.operator, e.assetIn, to, amount)
      : await driver.buildTransfer(wallet.address, e.assetIn, to, amount);
    return { txs, patch: { amountIn: amount.toString(), usdValue: await this.worth(e, amount), route: `→ ${to}` } };
  }

  /** A send of several was valued when it was queued: it asks nobody for a price again, which could take longer than the transfer. */
  private async worth(e: ExecutionRow, amount: bigint): Promise<number | null> {
    if (isOwnersSend(e) && e.usdValue !== null && amount === BigInt(e.amountIn)) return e.usdValue;
    return this.prices.valueUsd(e.chain, e.assetIn, amount).catch(() => null);
  }

  /**
   * How much of the coin a send of several takes now: what was asked, or less when the fees of the send cost more than was set apart for them.
   * Behind transfers that still wait on the chain it goes only as it was asked, and only if the coin covers it beside the most those may
   * take; else it waits until they are over and is measured again. Never more than is free: coin that arrived meanwhile may be a deposit
   * that is not credited yet. In the wallet's turn, and written before the turn ends: whoever reads what is free next finds it taken.
   */
  private async coinOfSend(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver): Promise<bigint> {
    const { maxFee } = await driver.estimateTransferFee(wallet.address, NATIVE, e.toAddress!, this.feeLevel(e)); // prepareTransfer checked it
    const reserve = keptFor(driver, maxFee);
    return walletTurn(wallet.id, async () => {
      const amount = BigInt(e.amountIn);
      const waiting = this.waitingBeside(e, driver);
      const claimed = () => (walletClaims(this.store, wallet.id).get(NATIVE) ?? 0n) - amount - feeReserveOfRow(e);
      const before = claimed();
      const balance = await driver.getBalance(wallet.address, NATIVE, this.readLanded(wallet.id));
      const after = claimed();
      const free = balance - (before > after ? before : after);
      const asked = this.askedOfCoin(e, driver, reserve);
      if (waiting.rows.length > 0) {
        if (asked >= amount && free - waiting.beyondReserve - maxFee >= amount) return amount;
        throw new WaitForWalletError("Waiting for the network fees of the other assets of this withdrawal", CHAINS[e.chain].blockTimeMs);
      }
      const all = free - reserve < asked ? free - reserve : asked;
      if (all <= 0n) throw underFee(e.chain, balance, reserve);
      if (all < amount) this.setParams(e, { note: "Sent balance minus the network fee" });
      this.store.updateExecution(e.id, { amountIn: all.toString() });
      return all;
    });
  }

  /**
   * The amount asked for. For all that was free, what is left of the fees set apart for the send goes with it where the coin goes alone, or that
   * dust would stay (and Solana refuses to leave an account with less than its rent); what they cost beyond that comes off.
   */
  private askedOfCoin(e: ExecutionRow, driver: ChainDriver, reserve: bigint): bigint {
    if (typeof e.params.sendMax !== "string") return BigInt(e.amountIn);
    const left = feesLeft(this.store, e) + feeReserveOfRow(e) - reserve;
    return BigInt(e.params.sendMax) + (driver.queuedTransfers && left > 0n ? 0n : left);
  }

  /** The wallet's other transactions that a node may hold, the most of its coin they may take, and how much of that was not set apart for them. */
  private waitingBeside(e: ExecutionRow, driver: ChainDriver): { rows: ExecutionRow[]; cost: bigint; beyondReserve: bigint } {
    const rows = this.store.executionsByStatus(IN_FLIGHT).filter((o) => o.walletId === e.walletId && o.id !== e.id && mayBeSent(o));
    let [cost, beyondReserve] = [0n, 0n];
    for (const o of rows) {
      const signed = openTx(o)?.signed;
      const most = (signed && driver.maxCost?.(signed)) ?? 0n;
      cost += most;
      if (most > feeReserveOfRow(o)) beyondReserve += most - feeReserveOfRow(o);
    }
    return { rows, cost, beyondReserve };
  }

  /**
   * How much of the bought coin this transfer may send now. The gas reserve stays, and so does the coin of the wallet's pots (it may be
   * the same coin: a pot in the chain's coin pays its own fees). What stays is owed (createRest). Nothing is sent, and it waits, while
   * there is no room, or while the fee would be out of proportion to a part.
   */
  private async roomForCoin(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, balance: bigint): Promise<bigint> {
    const coin = CHAINS[e.chain].nativeSymbol;
    const asked = owedBy(e);
    const reserve = BigInt(this.store.getSettings().gasReserve[e.chain] ?? CHAINS[e.chain].defaultGasReserve);
    const claimed = coinClaimedByOthers(this.store, e);
    const room = balance - (claimed > reserve ? claimed : reserve);
    const amount = asked < room ? asked : room;
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    const wait = (why: string): never => {
      if (!e.strategyId || (strategy && !isClosed(strategy))) throw new WaitForReserveError(why);
      this.noteKept(e, "stays");
      throw new SkipError(`Not sent: the strategy is closed, and the rest of the ${coin} stays on the wallet for network fees`);
    };
    if (amount <= 0n) return wait(`Waiting for more ${coin}: what was bought is within the gas reserve`);
    const part = amount < asked;
    if (part || this.keptBefore(e)) {
      const { fee } = await nativeFeeReserve(driver, wallet.address, e.toAddress!, this.feeLevel(e));
      if (Number(fee) * 100 > (strategy?.maxFeePct ?? PART_MAX_FEE_PCT) * Number(amount))
        return wait(`Waiting for more ${coin}: the network fee is too large for the part that can be sent now`);
    }
    if (part) this.setParams(e, { forwardAsked: asked.toString(), note: keptNote(e.chain, asked - amount, "follows") });
    // What is owed stays written: this attempt may never go out, and the next one may have room for a part again.
    else if (e.params.forwardAsked !== undefined) this.setParams(e, { note: undefined });
    return amount;
  }

  /** The transfer this one sends the rest of, or null. */
  private keptBefore(e: ExecutionRow): ExecutionRow | null {
    const before = e.parentId ? this.store.getExecution(e.parentId) : null;
    return before?.kind === "forward" ? before : null;
  }

  /** Says what became of the coin that this transfer had to send for others: the ones it follows, and those whose rest it took along. */
  private noteKept(e: ExecutionRow, outcome: "sent" | "stays"): void {
    const before = this.keptBefore(e);
    const carried = Array.isArray(e.params.carries) ? e.params.carries.flatMap((id) => this.store.getExecution(String(id)) ?? []) : [];
    if (before) this.setParams(before, { note: keptNote(before.chain, owedBy(before) - BigInt(before.amountIn), outcome) });
    for (const t of [...(before ? [before] : []), ...carried]) this.noteKept(t, outcome);
  }

  /**
   * Closing empty token accounts of the wallet; their rent returns to the wallet itself. What was asked for is checked again against
   * the chain and the strategies right before the transaction is built: an account that has received tokens since, or that a strategy
   * or an open buy needs now, is left out (and noted), never closed on the strength of an earlier look. Only the wallet's own accounts
   * can pass (closableNow). Nothing is spent but the network fee.
   */
  private async prepareClose(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver): Promise<Prepared> {
    if (!supportsClosingAccounts(driver)) throw new PermanentError("This network has no token accounts to close");
    const requested = Array.isArray(e.params.accounts) ? e.params.accounts.filter((a): a is string => typeof a === "string") : [];
    if (requested.length === 0) throw new PermanentError("No token accounts to close");
    const auto = isAutoClose(e);
    // Nobody asked for it, so it does not wait for days (an emergency stop, a locked vault): the next daily look decides afresh.
    if (auto && e.txs.length === 0 && Date.now() - Date.parse(e.createdAt) > RECLAIM_EVERY_MS)
      throw new SkipError("Not closed: it waited more than a day; the accounts are looked at again");
    // The engine's own close exists to bring real rent back: with live trading off there is nothing to show, not even a paper fill.
    if (auto && e.chain !== "mock" && this.modeFor(e) !== "live") throw new SkipError("Not closed: live trading is off");
    const { closable, dropped } = await closableNow(this.store, driver, wallet, requested, e.id, auto ? autoKeeper(this.store, wallet) : undefined);
    if (closable.length === 0) {
      const why = [...new Set(dropped.map((d) => d.why))].join("; ");
      throw new SkipError(`Nothing left to close: ${why}`);
    }
    // Nobody confirmed this close: it goes only while what is left of it still pays several times its fee.
    if (auto) {
      const fee = await driver.estimateCloseAccountsFee(closable.length, this.feeLevel(e));
      const back = closable.reduce((sum, a) => sum + a.rentLamports, 0n);
      if (!worthClosing(back, fee))
        throw new SkipError(`Not closed: the rent returned (${back}) is less than ${RECLAIM_MIN_RENT_TO_FEE} times the network fee (${fee})`);
    }
    const txs = await driver.buildCloseAccounts(
      wallet.address,
      closable.map((a) => a.account),
    );
    const rent = closable.reduce((sum, a) => sum + a.rentLamports, 0n);
    if (dropped.length > 0) {
      this.setParams(e, {
        accounts: closable.map((a) => a.account),
        note: `Left out ${dropped.length} of ${requested.length} account(s): ${[...new Set(dropped.map((d) => d.why))].join("; ")}`,
      });
    }
    const usd = await this.prices.valueUsd(e.chain, NATIVE, rent).catch(() => null);
    const many = closable.length === 1 ? "" : "s";
    return {
      txs,
      patch: {
        amountIn: rent.toString(),
        usdValue: usd,
        route: auto ? `Rent back: close ${closable.length} empty token account${many}` : `Close ${closable.length} token account${many}`,
      },
    };
  }

  /**
   * Never spend the gas reserve; never spend more than the wallet holds. Also returns the balance of the input asset. A pot that claims
   * more than that gets the rest back when the buy settles: one balance read writes nothing off, engine/books.ts tells a real shortfall.
   */
  private async clampToBalance(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, amount: bigint): Promise<{ amount: bigint; balance: bigint }> {
    const reserve = BigInt(this.store.getSettings().gasReserve[e.chain] ?? CHAINS[e.chain].defaultGasReserve);
    const vault = this.vaultContext(wallet, driver);
    if (vault) {
      // The vault holds the money; the operator pays gas, so the vault's native coin is all spendable.
      const opNative = await driver.getBalance(vault.operator, NATIVE);
      if (opNative < reserve / 4n) throw new SkipError(`Operator ${vault.operator} needs ${CHAINS[e.chain].nativeSymbol} for network fees`);
      const balance = await driver.getBalance(wallet.address, e.assetIn);
      if (balance <= 0n) throw new SkipError("Vault balance is zero");
      return { amount: amount > balance ? balance : amount, balance };
    }
    // Taken before the read and again after it: a transaction that settles in between is in neither the old balance nor the new claims.
    const before = this.claims(wallet.id, e.id);
    const at = this.readAt(wallet.id, driver);
    const shares = this.sharing.has(e.id);
    const [native, held, coin] = await Promise.all([
      driver.getBalance(wallet.address, NATIVE, at),
      e.assetIn === NATIVE ? null : driver.getBalance(wallet.address, e.assetIn, at),
      shares ? this.coinNeeded(e, wallet, driver, reserve) : 0n,
    ]);
    const after = this.claims(wallet.id, e.id);
    const others = [...new Map([...before, ...after]).values()];
    const claimedOf = (asset: string) => others.reduce((sum, c) => sum + (c.asset === asset ? c.amount : 0n) + (asset === NATIVE ? c.coin : 0n), 0n);
    // Only where steps share a wallet (or did, before the settings went off): elsewhere at most a transaction nobody has sent is open,
    // and its money is spent as before.
    if (this.sharesWallets(driver) || others.some((c) => c.coin > 0n)) {
      const [input, fees] = [claimedOf(e.assetIn), claimedOf(NATIVE)];
      const needed = coin > reserve / 4n ? coin : reserve / 4n;
      if ((input > 0n && (held ?? native - reserve) - input < amount) || (e.assetIn !== NATIVE && fees > 0n && native - fees < needed)) {
        // One settled during the read: its end has been announced already, and this buy may go on.
        if ([...before.keys()].some((id) => !after.has(id))) this.wake();
        throw new WaitForWalletError();
      }
    }
    const claim = (n: bigint) => this.claimed.set(e.id, { walletId: wallet.id, asset: e.assetIn, amount: n, coin });
    if (e.assetIn === NATIVE) {
      const available = native - reserve;
      if (available <= 0n) throw new SkipError(`Balance is within the gas reserve (${CHAINS[e.chain].nativeSymbol})`);
      if (amount > available) amount = available;
      claim(amount);
      return { amount, balance: native };
    }
    if (native < reserve / 4n && !(e.kind === "gas_topup" && (await this.paysForTopUp(e, wallet, driver, native)))) {
      const reason = `Not enough ${CHAINS[e.chain].nativeSymbol} for network fees`;
      // Pot money stays in the pot and is retried once the wallet has gas; nothing silently drops out of it.
      await this.warnOfCoin(e, wallet, driver, native, reason);
      if (isPotFunded(e)) this.deferToPot(e, reason, { scope: "strategy", cooldownMs: 10 * 60_000 });
      throw new SkipError(reason);
    }
    if (e.strategyId && native >= reserve / 4n) clearNoGas(this.store, e.strategyId, e.chain);
    const balance = held!; // read above for every input but the chain's coin
    if (balance <= 0n) throw new SkipError("Token balance is zero");
    if (amount > balance) amount = balance;
    claim(amount);
    return { amount, balance };
  }

  /** Tells the owner to send coin, unless the next batch of this pot can refill it by itself: then the buy only waits for that. */
  private async warnOfCoin(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, native: bigint, reason: string): Promise<void> {
    if (!e.strategyId) return;
    const refills = isPotFunded(e) && (await refillsItself(this.store, driver, { token: e.assetIn, feeLevel: this.feeLevel(e) }, wallet, native));
    if (!refills) warnNoGas(this.store, this.bus, e.strategyId, e.chain, reason);
  }

  /** The chain's coin a buy that shares its wallet may take: its network fee, and the rent of the accounts that receive what it buys. */
  private async coinNeeded(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, reserve: bigint): Promise<bigint> {
    const owners = [wallet.address, ...(e.toAddress && chooseDelivery(e, wallet, false).mode === "direct" ? [e.toAddress] : [])];
    const parts = await Promise.all([
      driver.estimateSwapFee(this.feeLevel(e)),
      ...owners.map(async (o) => (e.assetOut ? ((await driver.accountSetupCost?.(o, e.assetOut)) ?? 0n) : 0n)),
    ]).catch(() => null);
    // No estimate now: what a single buy has to leave on the wallet anyway.
    return parts === null ? reserve / 4n : parts.reduce((a, b) => a + b, 0n);
  }

  /** Whether the coin left pays for the refill's own approval and swap (on Solana also the wSOL account it opens and closes). */
  private async paysForTopUp(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, native: bigint): Promise<boolean> {
    const fee = await buyFee(driver, this.feeLevel(e), e.assetIn, { vault: false });
    const rent = driver.kind === "solana" ? ((await driver.accountSetupCost?.(wallet.address, WSOL_MINT)) ?? 0n) : 0n;
    return native >= fee + rent;
  }

  // ------------------------------------------------------------------ paper mode

  private async paperFill(e: ExecutionRow, wallet: WalletRow, driver: ChainDriver, txs: PreparedTx[]): Promise<void> {
    let note = "Paper trade: quote only";
    const first = txs[0];
    // Simulated deposits and forwards of paper buys have no real balance behind them: quote only.
    if (first && !this.simulatedFunds(e) && !e.parentId) {
      const sim = await driver.simulate(first, first.from ?? wallet.address, { feeLevel: this.feeLevel(e) });
      if (!sim.ok) throw simulationError("Simulation failed", sim);
      note =
        txs.length > 1
          ? `Paper trade: ${first.label} simulated, ${txs
              .slice(1)
              .map((t) => t.label)
              .join(", ")} quoted`
          : "Paper trade: simulated successfully";
    }
    const out = isTransfer(e) || isClose(e) ? e.amountIn : e.expectedOut;
    // Confirmed together with what the pot gets back of it (a buy the limits made smaller than its share) and its forward, in one transaction.
    const filled = this.store.transaction(() => {
      const row = this.advance(e, ["quoted"], { status: "confirmed", actualOut: out, error: null });
      if (row) settleUnspent(this.store, row, "left over after a smaller buy");
      // Nothing was swapped: what a conversion would have received comes back as test money, which only buys on paper.
      if (row) creditConversion(this.store, row, { simulated: true });
      if (row) this.createForward(row);
      return row;
    });
    if (!filled) return; // cancelled while the simulation ran
    this.startSlicePause(filled);
    this.bus.log("info", "executor.paper", `${note} — ${filled.route ?? filled.kind}`, { executionId: filled.id });
    this.afterConfirmed(filled);
  }

  // ------------------------------------------------------------------ live (and simulator) path

  /**
   * `after`: the receipt of the transaction this one follows in the same operation (the approval before its swap). The swap is
   * simulated and estimated at that block and signed above that nonce: a node one block behind the one that gave the receipt would
   * otherwise see no allowance yet (a sound swap fails its simulation with "STF") and count the approval's nonce as still free
   * (the swap is refused with "nonce too low").
   */
  private async signAndSend(
    e: ExecutionRow,
    wallet: WalletRow,
    driver: ChainDriver,
    txs: PreparedTx[],
    index: number,
    after?: { block: bigint; nonce: number | undefined },
  ): Promise<void> {
    const tx = txs[index];
    if (!tx) throw new PermanentError("Nothing to sign");
    const sim = await this.timed(e.id, "simulate", () =>
      driver.simulate(tx, tx.from ?? wallet.address, { feeLevel: this.feeLevel(e), ...(after ? { atBlock: after.block } : {}) }),
    );
    if (!sim.ok) {
      // Out of gas (fees, or rent for a token account) is not a broken trade: wait for the coin to arrive.
      if (await this.outOfGas(e, driver, sim.error))
        throw new WaitForGasError(`Waiting for ${CHAINS[e.chain].nativeSymbol} on the wallet to pay network fees and account rent`);
      throw simulationError(`Simulation failed (${tx.label})`, sim);
    }
    // The simulated result must honour the quote's floor: a route that would deliver less than minOut is never signed.
    if (!isTransfer(e) && tx.label === "swap" && sim.amountOut !== null && e.minOut !== null && sim.amountOut < BigInt(e.minOut)) {
      // The price moved since the quote, as when the swap itself refuses: a fresh quote is tried.
      throw new SwapSimulationError(`Simulation returned ${sim.amountOut} below the minimum ${e.minOut}; not signing`, "below the minimum", {
        programId: null,
        code: null,
        instruction: null,
        name: null,
        kind: "slippage",
      });
    }
    await this.guardBuiltGas(e, driver, tx, sim);
    await this.guardBuiltFee(e, driver, tx, sim);
    this.assertLiveAllowed(e);
    // Last look before the key is used: the emergency stop may have been switched on while the quote and simulation ran
    // (or, for the swap after its approval, while the approval was mined). The trade goes back to waiting; nothing is signed.
    const stopped = this.emergencyStopped(e);
    if (stopped) {
      this.advance(e, ["simulated"], {
        status: "pending",
        error: `Not signed: ${stopped}`,
        attempts: Math.max(0, e.attempts - 1),
        nextAttemptAt: Date.now() + 10_000,
      });
      return;
    }
    // The same last look for a stock buy that must wait for the US session: the market may have closed while it was quoted (or
    // while its approval was mined). Nothing is signed, and the attempt is given back.
    const opens = this.stockSessionClosed(e);
    if (opens) return this.waitForSession(e, ["simulated"], opens, Math.max(0, e.attempts - 1));
    // A cancel (or anything else) that took the execution out of "simulated" while the simulation ran wins over signing.
    if (this.store.getExecution(e.id)?.status !== "simulated") return;
    if (this.keyRevoked(e)) return;
    // Last look at where the output goes, right before the key is used: the owner may have taken the recipient out of the
    // address book since the quote, and a transaction that was signed is never re-routed afterwards. The preparation of the
    // recipient's account (requoteAfter) belongs to the same delivery: nothing is opened for an address that is no longer allowed.
    const direct = (tx.label === "swap" || tx.requoteAfter === true) && !isTransfer(e) && e.delivery === "direct";
    if (direct) {
      this.assertRecipientAllowed(e, e.strategyId ? this.store.getStrategy(e.strategyId) : null);
      this.assertRecipients(e, wallet, [tx], "direct");
    }
    const feeLevel = this.feeLevel(e);
    const nonce = this.reusableNonce(e, tx.label);
    const signOpts: SignOptions = { feeLevel, beforeSign: () => this.lastLook(e.id), ...(nonce !== undefined ? { nonce } : {}) };
    if (after) {
      signOpts.atBlock = after.block;
      if (after.nonce !== undefined) signOpts.minNonce = after.nonce + 1;
    }
    const sending = await this.nonceTurn(e, driver, signOpts, () => this.signAndStore(e, wallet, driver, txs, index, signOpts));
    await sending.sent;
  }

  /**
   * Withdrawals are signed one after another, each above every nonce of this wallet that a node may hold, and only while the coin covers it
   * beside those. The turn ends when the transaction is stored and marked as sent, before the network answers: from then on its bytes are sent
   * until they land, so the next nonce leaves no gap, whatever happens to the process or to the request.
   */
  private nonceTurn<T>(e: ExecutionRow, driver: ChainDriver, signOpts: SignOptions, sign: () => Promise<T>): Promise<T> {
    if (e.kind !== "withdraw" || !driver.queuedTransfers) return sign();
    return walletTurn(`nonce:${e.walletId}`, async () => {
      const { rows, cost } = this.waitingBeside(e, driver);
      const last = Math.max(-1, ...rows.map((o) => openTx(o)?.signed.validity.nonce ?? -1));
      if (last >= 0) signOpts.minNonce = last + 1;
      signOpts.waiting = { cost, ...this.readLanded(e.walletId) };
      try {
        return await sign();
      } catch (err) {
        if (!(err instanceof CoinShort)) throw err;
        if (rows.length > 0) throw new WaitForWalletError("Waiting for the network fees of the other assets of this withdrawal", CHAINS[e.chain].blockTimeMs);
        const vault = this.store.getWallet(e.walletId)?.vault;
        if (vault) throw new PermanentError(`Operator ${vault.operator} needs ${CHAINS[e.chain].nativeSymbol} for network fees`);
        // The coin itself is measured again; a token has nothing more to wait for.
        throw e.assetIn === NATIVE ? err : underFee(e.chain, err.held, err.fee);
      }
    });
  }

  /** Signs, stores, and lets the transaction go: `sent` is over when the network answered. */
  private async signAndStore(
    e: ExecutionRow,
    wallet: WalletRow,
    driver: ChainDriver,
    txs: PreparedTx[],
    index: number,
    signOpts: SignOptions,
  ): Promise<{ sent: Promise<void> }> {
    const tx = txs[index]!; // signAndSend found it
    const signed = await this.timed(e.id, "sign", () => this.vault.withSecret(wallet.secret!, walletAad(wallet), (key) => driver.sign(tx, key, signOpts)));
    const record: TxRecord = {
      label: tx.label,
      signed,
      state: "signed",
      signedAt: Date.now(),
      ...(tx.label === "swap" && !isTransfer(e) ? { amountIn: e.amountIn } : {}),
      ...(tx.label === "swap" && !isTransfer(e) && e.delivery
        ? { delivery: e.delivery, recipient: e.delivery === "direct" ? e.toAddress! : wallet.address }
        : {}),
      ...(tx.requoteAfter ? { requoteAfter: true } : {}),
      ...(tx.costs?.rentNative ? { rentNative: tx.costs.rentNative } : {}),
      ...(this.sharing.get(e.id)?.kind === "leg" ? { coinClaim: (this.claimed.get(e.id)?.coin ?? 0n).toString() } : {}),
    };
    // Persist before broadcast: the raw tx is the recovery point. The transactions that follow it (the swap after its approval) are
    // stored with it: a stop between two writes would leave a signed approval whose swap nobody remembers.
    e = this.saveWithParams(e, { status: "signed", txs: [...e.txs, record], txHash: signed.hash }, { remaining: txs.slice(index + 1) });
    // broadcast() decides and marks the send before it waits for anything. Wrapped, so that nobody waits for the network here.
    return { sent: this.broadcast(e, record) };
  }

  /**
   * The last look, right before the key is used and with no wait after it: every switch, the vault and the execution itself may have
   * changed while the chain was read.
   */
  private lastLook(id: string): void {
    if (!this.vault.unlocked) throw new VaultLockedError();
    const e = this.store.getExecution(id);
    if (e?.status !== "simulated" || this.keyRevoked(e)) throw new NotSignedError("Not signed: it was stopped meanwhile");
    if (!this.store.getWallet(e.walletId)?.enabled) throw new NotSignedError("Not signed: its wallet was disabled");
    this.assertLiveAllowed(e);
    const stopped = this.emergencyStopped(e);
    if (stopped) throw new NotSignedError(`Not signed: ${stopped}`);
    // Prepared again, it is then refused for good (prepareTransfer) or given back to its pot (prepareBuy).
    if (this.recipientRemoved(e)) throw new NotSignedError("Not signed: the recipient is no longer in the address book");
  }

  /**
   * First send or drop of a signed tx: read and written in one transaction, so it is dropped only while no send of it was tried, and sent
   * only while it was not dropped. Null: that was decided already, and the next step reads how.
   */
  private claimUnsent(
    rows: ExecutionRow[],
    record: TxRecord,
    tx: Partial<TxRecord>,
    patch: (e: ExecutionRow) => Partial<ExecutionPatch>,
  ): ExecutionRow[] | null {
    const next = this.store.transaction(() => {
      const now = rows.flatMap((r) => this.store.getExecution(r.id) ?? []);
      const mine = (t: TxRecord) => t.signed.hash === record.signed.hash && t.state === "signed" && t.sentAt === undefined;
      if (now.length < rows.length || !now.every((r) => r.txs.some(mine))) return null;
      return now.map((r) => this.store.updateExecution(r.id, { ...patch(r), txs: r.txs.map((t) => (mine(t) ? { ...t, ...tx } : t)) }));
    });
    for (const r of next ?? []) this.bus.publish({ type: "execution", execution: publicExecution(r) });
    return next;
  }

  /** Sends `record`; `rows`: the executions it carries, more than one for a sweep. What is stored of it is stored for all of them at once. */
  private async broadcast(e: ExecutionRow, record: TxRecord, rows: ExecutionRow[] = [e]): Promise<void> {
    const change = (patch: Partial<ExecutionPatch>, tx?: Partial<TxRecord>) => {
      const next = this.store.transaction(() =>
        rows.map((r) =>
          this.store.updateExecution(r.id, {
            ...patch,
            ...(tx ? { txs: r.txs.map((t) => (isOpen(t, record.signed.hash) ? { ...t, ...tx } : t)) } : {}),
          }),
        ),
      );
      rows = next;
      for (const r of next) this.bus.publish({ type: "execution", execution: publicExecution(r) });
    };
    const driver = this.chains.get(e.chain);
    if (record.state === "signed") {
      // Its bytes never left, so they can't land beside a new signature and its nonce is simply the next tx's. The executions go back to
      // where the last look would have left them: begin() ends each one or signs it anew, by the same rules as one never signed.
      const never = record.sentAt === undefined ? rows.map((r) => this.neverToBeSent(r)).find((reason) => reason !== null) : undefined;
      if (never) {
        const dropped = this.claimUnsent(rows, record, { state: "expired", neverLanded: true }, (r) => ({
          status: "pending",
          error: `Signed, not sent: ${never}`,
          attempts: Math.max(0, r.attempts - 1),
          nextAttemptAt: 0,
        }));
        if (dropped)
          this.bus.log("warn", "executor.dropped", `${record.label} ${record.signed.hash} was signed and is never sent: ${never}`, { executionId: e.id });
        return;
      }
      // First send of a signed tx (right after signing, or after a restart): every switch is checked again, because the
      // emergency stop may have gone on, or live trading off, since the signature. The tx is parked and re-checked later.
      const blocked = rows.map((r) => this.firstSendBlocked(r)).find((reason) => reason !== null);
      if (blocked) {
        change({ error: `Signed, not sent: ${blocked}`, nextAttemptAt: Date.now() + 10_000 });
        return;
      }
      // From the first attempt on, a node may hold the tx even when the call fails (a timeout, a refusal from one node of several):
      // the wallet waits for it (tick()). Stored before the call, so a stop during it can't lose the mark.
      if (record.sentAt === undefined && record.label === "swap") this.startSlicePause(e);
      if (record.sentAt === undefined) {
        const marked = this.claimUnsent(rows, record, { sentAt: Date.now() }, () => ({}));
        if (!marked) return;
        rows = marked;
      }
    }
    // The signature is made and its blockhash is running out: sending goes before the buys and scans waiting for the same endpoint.
    const sent = await this.timed(e.id, "send", () =>
      withRpcPriority(0, () => driver.broadcast(record.signed, { resend: record.lastBroadcastAt !== undefined })),
    );
    // A venue that lands the transaction itself (Jupiter /execute) learns its id only now: from here on that id is the transaction's hash.
    const hash = sent?.hash ?? record.signed.hash;
    const again = record.lastBroadcastAt !== undefined;
    change(
      { status: "submitted", ...(hash === record.signed.hash ? {} : { txHash: hash }) },
      { signed: { ...record.signed, hash }, state: "submitted", lastBroadcastAt: Date.now() },
    );
    // A transaction may be sent again every few seconds (see rebroadcastMs): the first send is the event, the rest is a line a minute.
    if (again)
      this.bus.logThrottled(`resent:${e.id}`, 60_000, "info", "executor.resent", `${record.label} sent again: ${hash}`, {
        executionId: e.id,
        chain: e.chain,
        txHash: hash,
      });
    else {
      const quotedAt = record.label === "swap" ? (e.quote as { quotedAt?: unknown } | null)?.quotedAt : undefined;
      this.bus.log("info", "executor.broadcast", `${record.label} sent: ${hash}`, {
        executionId: e.id,
        chain: e.chain,
        txHash: hash,
        ...(typeof quotedAt === "number" ? { quoteAgeMs: Date.now() - quotedAt } : {}),
      });
    }
  }

  private async track(e: ExecutionRow): Promise<void> {
    const driver = this.chains.get(e.chain);
    const index = e.txs.findIndex((t) => t.state === "signed" || t.state === "submitted");
    let record = e.txs[index];
    if (!record) throw new PermanentError("In-flight execution without a pending transaction");
    const mark = (change: Partial<TxRecord>): TxRecord[] => e.txs.map((t, i) => (i === index ? { ...t, ...change } : t));

    const wallet = this.store.getWallet(e.walletId)!;
    // A forward of the native coin moves a known amount; there is nothing to measure on the receiving side. A direct buy
    // is measured where it was paid: at the recipient (the mode is read from the tx itself, see TxRecord.delivery).
    const owner = !isTransfer(e) && (record.delivery ?? e.delivery) === "direct" ? (record.recipient ?? e.toAddress!) : wallet.address;
    // Closing accounts is measured as the coin the wallet gained: the rent that came back.
    const watch = isTransfer(e)
      ? e.assetIn === NATIVE
        ? undefined
        : { owner: e.toAddress!, asset: e.assetIn }
      : isClose(e)
        ? { owner: wallet.address, asset: NATIVE }
        : { owner, asset: e.assetOut! };
    const asked = record.signed;
    const status = await this.timed(e.id, "confirm", () => driver.getTxStatus(asked, watch));

    if (status.state !== "expired" && record.expiredChecks) {
      // The sightings have to be consecutive: any other answer starts the count again.
      e = this.save(e, { txs: mark({ expiredChecks: undefined, lastExpiredCheckAt: undefined }) });
      record = e.txs[index]!;
    }

    if (status.state === "pending") {
      // A tx persisted as "signed" may never have reached the network (crash right after signing); broadcast() re-checks the switches first.
      if (record.state === "signed") return this.broadcast(e, record);
      // The same signed bytes, so at most one of the sends can ever land; the tx is only given up on once its blockhash is gone (below).
      // A venue that lands it itself (Jupiter /execute) is asked at the default pace: the driver's interval is for sending to the network.
      const every = record.signed.order ? REBROADCAST_MS : (driver.rebroadcastMs ?? REBROADCAST_MS);
      if (Date.now() - (record.lastBroadcastAt ?? 0) > every) {
        await this.broadcast(e, record).catch((err: unknown) => {
          // Tried again on the next tick; said once a minute so a rate-limited node shows in the log instead of looking like a silent chain.
          this.bus.logThrottled(`resend:${e.id}`, 60_000, "warn", "executor.rebroadcast", `${record.label} could not be sent again: ${errorMessage(err)}`, {
            executionId: e.id,
            chain: e.chain,
            txHash: record.signed.hash,
          });
        });
      }
      return;
    }
    if (status.state === "expired") {
      // One "expired" answer proves little: another node may know the receipt. The tx is given up on only when the answer
      // repeats, spaced apart, and (EVM) the nonce is used at confirmation depth. The count is stored with the tx, so a
      // restart neither loses nor skips it.
      const now = Date.now();
      const last = record.lastExpiredCheckAt ?? 0;
      if (now - last < EXPIRY_GAP_MS) {
        this.save(e, { nextAttemptAt: Math.max(e.nextAttemptAt, last + EXPIRY_GAP_MS) });
        return;
      }
      const seen = (record.expiredChecks ?? 0) + 1;
      if (seen < EXPIRY_CHECKS) {
        this.save(e, { txs: mark({ expiredChecks: seen, lastExpiredCheckAt: now }), nextAttemptAt: now + EXPIRY_GAP_MS });
        return;
      }
      // Given up on. An approval or an opened account harms nothing done twice. What moves money is replaced only with the proof that it
      // never landed: a node that pruned its history says "expired" of a swap that did. One that no node was ever sent needs none.
      const proven =
        movesMoney(e, record) && ((record.state === "signed" && record.sentAt === undefined) || (await neverLanded(this.store, driver, wallet, asked)));
      const txs = mark({ state: "expired", expiredChecks: seen, lastExpiredCheckAt: now, ...(proven ? { neverLanded: true as const } : {}) });
      if (movesMoney(e, record) && !proven) {
        const sentAt = record.sentAt ?? record.signedAt ?? Date.parse(e.createdAt);
        if (now - sentAt <= NORMAL_AGE_MS.sent) {
          const wait = Math.min(PROOF_GAP_CAP_MS, EXPIRY_GAP_MS * 2 ** (seen - EXPIRY_CHECKS));
          this.save(e, {
            txs: mark({ expiredChecks: seen, lastExpiredCheckAt: now }),
            error: `${record.label} looks expired; waiting for the proof that it never landed`,
            nextAttemptAt: now + wait,
          });
          return;
        }
        // Too long: it ends without a replacement and without its money. engine/books.ts goes on looking, and tells the owner.
        this.finish(
          e,
          { status: "failed", txs, error: "Transaction looks expired, but no node can prove that it never landed" },
          "the transaction looks expired, without a proof",
        );
      } else if (e.attempts >= MAX_ATTEMPTS) {
        this.finish(
          e,
          { status: "failed", txs, error: "Transaction expired before inclusion (max attempts reached)" },
          "the transaction expired before inclusion",
        );
      } else {
        this.save(e, { status: "pending", txs, error: "Transaction expired before inclusion; retrying", nextAttemptAt: Date.now() + 5_000 });
      }
      this.bus.log("warn", "executor.expired", `${record.label} expired: ${record.signed.hash}`, { executionId: e.id });
      return;
    }

    if (status.height !== undefined && status.height > (this.landedAt.get(e.walletId) ?? 0n)) this.landedAt.set(e.walletId, status.height);
    const fee = (BigInt(e.feeNative ?? "0") + (status.fee ?? 0n)).toString();
    if (status.state === "failed") {
      const txs = mark({ state: "failed", fee: status.fee?.toString() });
      const market = !isTransfer(e) && record.label === "swap" ? status.failure : undefined;
      const step = market ? this.noteRefusal(e, market, 2, true) : null;
      if (step?.limitHit) this.noteError(e, { limitHit: step.limitHit });
      // A reverted transaction spent its fee, never its input: the buy's money goes back to the pot with its final status.
      e = this.finish(
        e,
        { status: "failed", txs, feeNative: fee, error: `On-chain failure (${record.label}): ${status.error}` },
        `${record.label} reverted on chain`,
      ).row;
      if (e.kind === "auto_buy" && record.label === "swap")
        this.applyHold(
          e,
          {
            scope: "asset",
            code: market ? `swap_${market.kind}` : "reverted",
            class: "market",
            ...(step?.limitHit ? { detail: { limitHit: step.limitHit } } : {}),
          },
          `swap reverted: ${status.error}`,
        );
      this.bus.log("error", "executor.failed", `${record.label} reverted: ${status.error}`, { executionId: e.id, txHash: record.signed.hash });
      await this.recordFeeUsd(e);
      return;
    }

    const txs = mark({ state: "confirmed", fee: status.fee.toString(), amountOut: status.amountOut?.toString() ?? null });
    // The confirmation is written together with where it leads (requote, next transaction, done): a stop between two writes
    // would leave a submitted buy with nothing in flight, which track() could only retry for ever.
    if (record.requoteAfter) {
      // A preparation tx landed (e.g. the recipient's token account now exists): what the swap needs has changed, so it is
      // quoted and built again instead of signing the txs prepared before. Not a failed attempt.
      const requotes = Number(e.params.requotes ?? 0) + 1;
      if (requotes > MAX_REQUOTES) {
        this.finish(
          e,
          { txs, feeNative: fee, status: "failed", error: `The route kept needing preparation steps (${record.label}); stopped after ${MAX_REQUOTES}` },
          "the route kept needing preparation steps",
        );
        return;
      }
      this.saveWithParams(
        e,
        { txs, feeNative: fee, status: "pending", error: null, attempts: Math.max(0, e.attempts - 1), nextAttemptAt: 0 },
        { requotes, remaining: [] },
      );
      this.bus.log("info", "executor.requote", `${record.label} confirmed; quoting the buy again`, { executionId: e.id, txHash: record.signed.hash });
      return;
    }
    // The swap is the last transaction of a buy. One that turned up after being given up on may find the transactions of a later
    // attempt still listed: signing those would buy twice.
    const remaining = record.label === "swap" ? [] : ((e.params.remaining as PreparedTx[] | undefined) ?? []);
    if (remaining.length > 0) {
      // e.g. the swap after its approval: simulate and sign it now that the approval has landed.
      const wallet2 = this.store.getWallet(e.walletId)!;
      if (this.sharing.has(e.id))
        this.claimed.set(e.id, { walletId: e.walletId, asset: e.assetIn, amount: BigInt(e.amountIn), coin: BigInt(record.coinClaim ?? "0") });
      e = this.save(e, { txs, feeNative: fee, status: "simulated" });
      await this.signAndSend(e, wallet2, driver, remaining, 0, { block: status.height, nonce: record.signed.validity.nonce });
      return;
    }
    // A buy whose output could not be measured is credited with its guaranteed floor, never the quote's hope: a forward of
    // the bought amount must not be able to exceed what actually arrived.
    const out = status.amountOut ?? (isTransfer(e) ? BigInt(e.amountIn) : null);
    // Only a measured amount is a receipt. Without one the guaranteed minimum is stored and flagged as such.
    const confirmed = e;
    // What the swap that landed spent. A record of an older version doesn't say, and the row may hold a later attempt's smaller amount:
    // the whole share counts as spent then, so nothing goes back to the pot on a guess.
    const spent = record.amountIn ?? (!isTransfer(e) && isPotFunded(e) ? potAmount(e).toString() : undefined);
    if (record.amountIn === undefined && spent !== undefined && spent !== e.amountIn) {
      this.bus.log(
        "warn",
        "executor.spent_unknown",
        `${record.label} ${record.signed.hash} landed, signed by a version that did not store its amount: all ${spent} of ${e.assetIn} counts as spent (the last plan said ${e.amountIn})`,
        { executionId: e.id, txHash: record.signed.hash },
      );
    }
    // Confirmed together with what the pot gets back of it (a buy the limits made smaller than its share) and its forward, in one transaction.
    e = this.store.transaction(() => {
      const row = this.saveWithParams(
        confirmed,
        {
          txs,
          feeNative: fee,
          status: "confirmed",
          actualOut: out?.toString() ?? confirmed.minOut ?? confirmed.expectedOut,
          error: null,
          // The mode of the tx that landed, which may differ from the latest prepared one (an earlier attempt that turned up after all).
          ...(!isTransfer(confirmed) && record.delivery ? { delivery: record.delivery } : {}),
          ...(spent !== undefined ? { amountIn: spent } : {}),
        },
        // Money an older version wrote off was a later attempt's, not of the swap that landed.
        isTransfer(confirmed) ? {} : { outMeasured: status.amountOut !== null && status.amountOut !== undefined, unbackedAmount: undefined },
      );
      this.settle(row, "left over after a smaller buy");
      creditConversion(this.store, row, { simulated: false });
      this.createForward(row);
      this.createRest(row);
      return row;
    });
    await this.recordFeeUsd(e);
    if (e.delivery === "direct" && e.minOut && out !== null && out < BigInt(e.minOut)) {
      // The router enforced the minimum on what the pool paid, the recipient got less: a token that takes a fee when it moves.
      this.bus.log(
        "warn",
        "executor.short_delivery",
        `The recipient received ${out} of ${e.assetOut}, below the guaranteed minimum ${e.minOut}: the token probably charges a transfer fee`,
        { executionId: e.id, txHash: record.signed.hash },
      );
    }
    this.bus.log("info", "executor.confirmed", `${e.kind} confirmed: ${e.route ?? ""} ${record.signed.hash}`, {
      executionId: e.id,
      txHash: record.signed.hash,
    });
    this.afterConfirmed(e);
  }

  // ------------------------------------------------------------------ several forwards in one transaction (ADR 0015)

  private async sweepStep(rows: ExecutionRow[]): Promise<void> {
    const [first] = rows;
    if (!first) return;
    for (const e of rows) this.clock.start(e);
    try {
      await withWaitMeter(
        (kind, ms) => this.clock.add(first.id, kind, ms),
        () => withRpcPriority(0, () => (openTx(first) ? this.trackSweep(rows) : this.startSweep(rows))),
      );
    } catch (err) {
      try {
        const now = rows.flatMap((e) => this.store.getExecution(e.id) ?? []);
        const unsigned = now.filter((e) => PRE_SIGN.includes(e.status));
        const waits = err instanceof WaitForWalletError || err instanceof NotSignedError || err instanceof VaultLockedError;
        // Whatever is wrong with sending them together is no verdict on any of them: alone, each gets its own.
        if (unsigned.length > 0 && !waits && classifyFailure(err).class !== "infrastructure") this.release(unsigned, errorMessage(err), true);
        else for (const e of now) this.handleError(e, err);
      } catch {
        // The database closed under a running step: every transition was stored before its side effect.
      }
    } finally {
      for (const e of rows) {
        this.claimed.delete(e.id);
        this.clock.stop(e);
      }
      this.watch(first);
      const after = rows.map((e) => [e.id, this.progress(e)] as const);
      for (const [id, how] of after) if (how === "ended") this.logTiming(id);
      if (after.some(([, how]) => how !== "waits")) this.wake();
    }
  }

  /** Forwards that did not go together go back to waiting, the attempt given back; `alone`: each on its own from now on. */
  private release(rows: readonly ExecutionRow[], why: string | null, alone: boolean): void {
    const next = this.store.transaction(() =>
      rows.flatMap((e) => {
        const row = this.store.transitionExecution(e.id, PRE_SIGN, {
          status: "pending",
          error: why,
          attempts: Math.max(0, (this.store.getExecution(e.id)?.attempts ?? 1) - 1),
          nextAttemptAt: 0,
        });
        if (row && alone) this.setParams(row, { runAlone: true });
        return row ?? [];
      }),
    );
    for (const row of next) this.bus.publish({ type: "execution", execution: publicExecution(row) });
  }

  private async startSweep(planned: ExecutionRow[]): Promise<void> {
    const [first] = planned;
    const wallet = first && this.store.getWallet(first.walletId);
    const driver = first && this.chains.get(first.chain);
    if (!first?.toAddress || !wallet?.secret || !wallet.enabled || !driver?.buildSweep) return this.release(planned, null, true);
    if (!this.vault.unlocked) throw new VaultLockedError();
    const to = first.toAddress;
    const barred = planned.filter((e) => !this.recipientAllowed(e) || sendKeyEnded(this.store, e));
    if (barred.length > 0) this.release(barred, null, true);
    let rows = planned
      .filter((e) => !barred.includes(e))
      .flatMap((e) => this.advance(e, PRE_SIGN, { status: "quoted", mode: this.modeFor(e), attempts: e.attempts + 1, error: null }) ?? []);
    if (rows.length === 0) return;

    const before = { claims: this.claims(wallet.id, first.id), spokenFor: this.coinSpokenFor(first) };
    const at = this.readLanded(wallet.id);
    const feeLevel = this.feeLevel(first);
    const build = driver.buildSweep(
      wallet.address,
      to,
      rows.map((e) => ({ asset: e.assetIn, amount: BigInt(e.amountIn) })),
      feeLevel,
      at,
    );
    const [{ tx, included, alone, coin }, native, ...values] = await this.timed(first.id, "quote", () =>
      Promise.all([build, driver.getBalance(wallet.address, NATIVE, at), ...rows.map((e) => this.worth(e, BigInt(e.amountIn)))]),
    );
    const byItem = rows;
    for (const { index, reason } of alone) this.release([byItem[index]!], `Goes in a transaction of its own: ${reason}`, true); // positions in what was asked
    const usd = new Map(byItem.map((e, i) => [e.id, values[i] ?? null]));
    rows = included.map((i) => byItem[i]!);
    this.release(
      byItem.filter((e, i) => !rows.includes(e) && !alone.some((a) => a.index === i)),
      null,
      false,
    );
    if (!tx || rows.length === 0) return;

    // As for a buy (clampToBalance): the fee and the rents are claimed before anything is signed, next to what the others may take.
    if (!this.sweepCovered(rows, { coin, native }, before)) return this.release(rows, null, true); // alone, each opens one account and is measured
    for (const [i, e] of rows.entries())
      this.claimed.set(e.id, { walletId: wallet.id, asset: e.assetIn, amount: BigInt(e.amountIn), coin: i === 0 ? coin : 0n });

    rows = rows.flatMap((e) => this.advance(e, ["quoted"], { status: "simulated", usdValue: usd.get(e.id) ?? null, route: `→ ${to}` }) ?? []);
    if (rows.length < included.length) return this.release(rows, null, false); // one was cancelled: the others without it
    const sim = await this.timed(first.id, "simulate", () => driver.simulate(tx, wallet.address, { feeLevel }));
    if (!sim.ok) {
      const culprit = sim.failedItem === undefined ? undefined : rows[sim.failedItem];
      const why = `Goes in a transaction of its own: ${sim.error ?? "the shared one fails"}`;
      if (!culprit) return this.release(rows, why, true);
      this.release([culprit], why, true);
      return this.release(
        rows.filter((e) => e !== culprit),
        null,
        false,
      );
    }
    // The last looks a single forward gets, for each of them.
    if (rows.some((e) => this.store.getExecution(e.id)?.status !== "simulated" || this.emergencyStopped(e))) return this.release(rows, null, false);
    if (rows.some((e) => !this.recipientAllowed(e) || sendKeyEnded(this.store, e))) return this.release(rows, null, true);
    const signed = await this.timed(first.id, "sign", () =>
      this.vault.withSecret(wallet.secret!, walletAad(wallet), (key) =>
        driver.sign(tx, key, { feeLevel, beforeSign: () => rows.forEach((e) => this.lastLook(e.id)) }),
      ),
    );
    const record: TxRecord = { label: tx.label, signed, state: "signed", signedAt: Date.now(), sweep: rows.map((e) => e.id) };
    // One transaction of the database for all of them, before it is sent: after a stop either every row knows it or it never left.
    const stored = this.store.transaction(() =>
      rows.map((e, i) =>
        this.store.updateExecution(e.id, { status: "signed", txs: [...e.txs, { ...record, coinClaim: i === 0 ? coin.toString() : "0" }], txHash: signed.hash }),
      ),
    );
    for (const row of stored) this.bus.publish({ type: "execution", execution: publicExecution(row) });
    await this.broadcast(stored[0]!, record, stored); // `rows` is not empty
  }

  /** Whether the wallet's coin pays for a shared transaction (`coin`: its fee and the rents of the accounts it opens) beside what others may take. */
  private sweepCovered(
    rows: ExecutionRow[],
    { coin, native }: { coin: bigint; native: bigint },
    before: { claims: Map<string, Claim>; spokenFor: bigint },
  ): boolean {
    const first = rows[0]!; // startSweep has at least one
    const ids = new Set(rows.map((e) => e.id));
    const others = [...new Map([...before.claims, ...this.claims(first.walletId, first.id)])].filter(([id]) => !ids.has(id));
    const taken = others.reduce((sum, [, c]) => sum + c.coin + (c.asset === NATIVE ? c.amount : 0n), 0n);
    if (native - taken < coin) {
      if (taken > 0n) throw new WaitForWalletError();
      return false; // really short
    }
    // More than was set apart for a withdrawal comes out of coin that is nobody's (assertRentCovered), which others of the send may need too.
    const beyond = first.kind === "withdraw" ? coin - rows.reduce((sum, e) => sum + feeReserveOfRow(e), 0n) : 0n;
    if (beyond <= 0n) return true;
    // Not for one that stepped back meanwhile: two that wait for each other would do so for ever.
    if (others.some(([id]) => this.store.getExecution(id)?.status !== "pending")) throw new WaitForWalletError();
    return beyond <= this.freeCoin(first, native, before.spokenFor);
  }

  /** The outcome of a shared transaction, written to every forward it carries at once. The rules are those of track(). */
  private async trackSweep(rows: ExecutionRow[]): Promise<void> {
    const [first] = rows;
    const record = first && openTx(first);
    if (!first?.toAddress || !record?.sweep) throw new PermanentError("In-flight execution without a pending transaction");
    const driver = this.chains.get(first.chain);
    const wallet = this.store.getWallet(first.walletId)!; // a wallet with open executions can't be deleted
    const settle = (
      change: Partial<TxRecord> | ((e: ExecutionRow, i: number) => Partial<TxRecord>),
      patch: (e: ExecutionRow, i: number) => Partial<ExecutionPatch>,
      alone = false,
    ) => {
      const next = this.store.transaction(() => {
        const written = rows.map((e, i) => {
          const txs = e.txs.map((t) => (isOpen(t, record.signed.hash) ? { ...t, ...(typeof change === "function" ? change(e, i) : change) } : t));
          const row = this.store.updateExecution(e.id, { txs, ...patch(e, i) });
          if (alone) this.setParams(row, { runAlone: true });
          return row;
        });
        // Once all of them are written: what goes back of one's fee depends on what the others paid (settlement.ts).
        written.filter((row) => !ACTIVE.includes(row.status)).forEach((row) => this.settle(row, "the shared transfer sent nothing"));
        return written;
      });
      for (const row of next) this.bus.publish({ type: "execution", execution: publicExecution(row) });
      return next;
    };
    const watch = { owner: first.toAddress, asset: first.assetIn, also: rows.slice(1).map((e) => e.assetIn) };
    const status = await this.timed(first.id, "confirm", () => driver.getTxStatus(record.signed, watch));
    const now = Date.now();

    if (status.state === "pending") {
      if (record.expiredChecks) rows = settle({ expiredChecks: undefined, lastExpiredCheckAt: undefined }, () => ({}));
      const send = this.broadcast.bind(this, rows[0]!, openTx(rows[0]!) ?? record, rows);
      if (record.state === "signed") return send();
      if (now - (record.lastBroadcastAt ?? 0) <= (driver.rebroadcastMs ?? REBROADCAST_MS)) return;
      return send().catch((err: unknown) => {
        this.bus.logThrottled(`resend:${first.id}`, 60_000, "warn", "executor.rebroadcast", `transfer could not be sent again: ${errorMessage(err)}`, {
          executionId: first.id,
          chain: first.chain,
          txHash: record.signed.hash,
        });
      });
    }

    if (status.state === "expired") {
      const last = record.lastExpiredCheckAt ?? 0;
      if (now - last < EXPIRY_GAP_MS) {
        settle({}, (e) => ({ nextAttemptAt: Math.max(e.nextAttemptAt, last + EXPIRY_GAP_MS) }));
        return;
      }
      const seen = (record.expiredChecks ?? 0) + 1;
      const checked = { expiredChecks: seen, lastExpiredCheckAt: now };
      if (seen < EXPIRY_CHECKS) {
        settle(checked, () => ({ nextAttemptAt: now + EXPIRY_GAP_MS }));
        return;
      }
      const unsent = record.state === "signed" && record.sentAt === undefined;
      if (unsent || (await neverLanded(this.store, driver, wallet, record.signed)))
        settle({ ...checked, state: "expired", neverLanded: true }, (e) =>
          e.attempts >= MAX_ATTEMPTS
            ? { status: "failed", error: "Transaction expired before inclusion (max attempts reached)" }
            : { status: "pending", error: "Transaction expired before inclusion; retrying", nextAttemptAt: now + 5_000 },
        );
      else if (now - (record.sentAt ?? record.signedAt ?? Date.parse(first.createdAt)) <= NORMAL_AGE_MS.sent) {
        const wait = Math.min(PROOF_GAP_CAP_MS, EXPIRY_GAP_MS * 2 ** (seen - EXPIRY_CHECKS));
        settle(checked, () => ({ error: "transfer looks expired; waiting for the proof that it never landed", nextAttemptAt: now + wait }));
        return;
      } else
        settle({ ...checked, state: "expired" }, () => ({ status: "failed", error: "Transaction looks expired, but no node can prove that it never landed" }));
      this.bus.log("warn", "executor.expired", `transfer of ${rows.length} tokens expired: ${record.signed.hash}`, { executionId: first.id });
      return;
    }

    if (status.height !== undefined && status.height > (this.landedAt.get(first.walletId) ?? 0n)) this.landedAt.set(first.walletId, status.height);
    const { sweep } = record;
    const places = rows.map((e) => sweep.indexOf(e.id));
    const parts = feeParts(status, places, sweep.length);
    const feeNative = (e: ExecutionRow, i: number) => (BigInt(e.feeNative ?? "0") + parts[i]!).toString();
    if (status.state === "failed") {
      // Nothing moved. Which token it was is not known for certain: each goes alone, and what fails alone ends as before.
      const error = `On-chain failure (transfer): ${status.error}`;
      settle(
        (_e, i) => ({ state: "failed", fee: parts[i]!.toString() }),
        (e, i) => ({
          feeNative: feeNative(e, i),
          error,
          ...(e.attempts >= MAX_ATTEMPTS ? { status: "failed" as const } : { status: "pending" as const, nextAttemptAt: 0 }),
        }),
        true,
      );
      this.bus.log("warn", "executor.sweep_failed", `${rows.length} forwards in one transaction were refused; each goes alone: ${status.error}`, {
        executionId: first.id,
        txHash: record.signed.hash,
      });
      return;
    }
    const outs = [status.amountOut, ...(status.alsoOut ?? [])];
    const done = settle(
      (_e, i) => ({ state: "confirmed", fee: parts[i]!.toString(), amountOut: outs[i]?.toString() ?? null }),
      (e, i) => ({
        status: "confirmed",
        feeNative: feeNative(e, i),
        actualOut: (outs[i] ?? BigInt(e.amountIn)).toString(),
        error: null,
      }),
    );
    for (const e of done) {
      this.bus.log("info", "executor.confirmed", `${e.kind} confirmed: ${e.route ?? ""} ${record.signed.hash}`, {
        executionId: e.id,
        txHash: record.signed.hash,
      });
      await this.recordFeeUsd(e);
    }
  }

  /** What an execution that ended without going through paid all the same (the approval of a refused buy), in dollars. Never throws. */
  private async recordLostFee(id: string): Promise<void> {
    try {
      const e = this.store.getExecution(id);
      if (e && ["skipped", "failed", "cancelled"].includes(e.status) && e.feeUsd === null && BigInt(e.feeNative ?? "0") > 0n) await this.recordFeeUsd(e);
    } catch {
      // The database closed under a running step (shutdown): the fee stays recorded in the chain's coin.
    }
  }

  private async recordFeeUsd(e: ExecutionRow): Promise<void> {
    if (!e.feeNative) return;
    const usd = await this.prices.valueUsd(e.chain, NATIVE, BigInt(e.feeNative)).catch(() => null);
    if (usd !== null) this.save(e, { feeUsd: usd });
  }

  /**
   * Buys that were bought to the wallet for a forward destination get a child transfer of exactly what was received. A buy that
   * paid its recipient directly (or has no one to pay) never does, whatever happened since: the mode is stored with the buy.
   * Executions from before the mode was recorded (delivery null) keep the old rule: a forward whenever there is a destination.
   * At most one forward per buy is also guaranteed by the unique index executions_parent_kind. Called in the transaction that
   * confirms the buy: a stop right after it can't leave the bought tokens on the wallet with nobody to send them.
   */
  private createForward(e: ExecutionRow): ExecutionRow | null {
    if ((e.kind !== "auto_buy" && e.kind !== "manual_buy") || !e.toAddress || !e.actualOut || BigInt(e.actualOut) <= 0n) return null;
    if (e.delivery === "direct" || e.delivery === "none") return null;
    if (this.stopsHere(e, receivedAsset(e.assetOut!), BigInt(e.actualOut))) return null;
    const { sum: carried, ids: carries } = this.takeWaitingRests(e);
    const note = carried > 0n ? { carries, note: `Includes ${coinAmount(e.chain, carried)} kept earlier for network fees` } : {};
    const groupId = typeof e.params.groupId === "string" ? { groupId: e.params.groupId } : {};
    return this.store.insertExecution({
      kind: "forward",
      mode: e.mode,
      status: "pending",
      chain: e.chain,
      walletId: e.walletId,
      depositId: null,
      strategyId: e.strategyId,
      parentId: e.id,
      assetIn: receivedAsset(e.assetOut!),
      assetOut: null,
      amountIn: (BigInt(e.actualOut) + carried).toString(),
      toAddress: e.toAddress,
      // The forward of a buy that belongs to an operation (convert and send) is read with it.
      params: { ...groupId, ...note },
    });
  }

  /**
   * What the gas reserve kept of a transfer of bought coin is a transfer of its own, a child of the one that kept it: at most one per
   * transfer (executions_parent_kind), written with that transfer's confirmation, so a stop can neither lose it nor send it twice.
   */
  private createRest(e: ExecutionRow): void {
    if (e.kind !== "forward" || e.assetIn !== NATIVE) return;
    const rest = owedBy(e) - BigInt(e.amountIn);
    if (rest <= 0n) {
      this.noteKept(e, "sent");
      return;
    }
    if (this.stopsHere(e, NATIVE, rest)) {
      this.setParams(e, { note: keptNote(e.chain, rest, "stays") });
      return;
    }
    this.store.insertExecution({
      kind: "forward",
      mode: e.mode,
      status: "pending",
      chain: e.chain,
      walletId: e.walletId,
      depositId: null,
      strategyId: e.strategyId,
      parentId: e.id,
      assetIn: NATIVE,
      assetOut: null,
      amountIn: rest.toString(),
      toAddress: e.toAddress,
      params: { waitingFor: "reserve", ...(typeof e.params.groupId === "string" ? { groupId: e.params.groupId } : {}) },
      error: `Waiting for more ${CHAINS[e.chain].nativeSymbol}: what was bought is within the gas reserve`,
      nextAttemptAt: Date.now() + RESERVE_WAIT_MS,
    });
  }

  /**
   * Whether the wallet of ours that `e` was for was removed since, and its key with it (ADR 0029): a trade given up on can turn up after
   * that. Nothing more is sent there; what was bought stays on its wallet and the owner is told. Never throws: the trade has landed, and
   * its confirmation is written in this transaction.
   */
  private stopsHere(e: ExecutionRow, asset: string, amount: bigint): boolean {
    if (!this.store.removedDestination(e.chain, e.toAddress, e.createdAt)) return false;
    this.setParams(e, { recipientRemoved: true });
    this.bus.log(
      "warn",
      "forward.recipient_removed",
      `Not sent on: ${coinText(this.store, e.chain, asset, amount)} stays on the wallet that bought it, because the wallet it was for (${e.toAddress}) was removed`,
      { executionId: e.id, strategyId: e.strategyId, walletId: e.walletId, chain: e.chain, to: e.toAddress },
    );
    return true;
  }

  /**
   * The next transfer of the strategy's bought coin to the same address takes along what earlier ones kept, for one network fee. In the
   * transaction that creates it. Only what has no transaction: one that may have been sent is never sent again.
   */
  private takeWaitingRests(buy: ExecutionRow): { sum: bigint; ids: string[] } {
    if (!buy.strategyId || receivedAsset(buy.assetOut!) !== NATIVE) return { sum: 0n, ids: [] };
    let sum = 0n;
    const ids: string[] = [];
    for (const e of this.store.executionsByStatus(["pending"])) {
      if (!waitsForReserve(e) || e.txs.length > 0 || e.strategyId !== buy.strategyId || e.walletId !== buy.walletId || e.mode !== buy.mode) continue;
      if (e.assetIn !== NATIVE || e.toAddress !== buy.toAddress || !this.keptBefore(e)) continue;
      const row = this.advance(e, ["pending"], { status: "cancelled", error: "Sent together with a later transfer to the same address" });
      if (!row) continue;
      ids.push(row.id);
      sum += owedBy(row);
    }
    return { sum, ids };
  }

  private afterConfirmed(e: ExecutionRow): void {
    if (e.kind === "auto_buy" && e.assetOut) this.health.recordSuccess(e.chain, e.assetOut);
    for (const child of this.store.childExecutions([e.id]))
      if (child.kind === "forward") this.bus.publish({ type: "execution", execution: publicExecution(child) });
  }

  // ------------------------------------------------------------------ errors & persistence

  /** A patch and a merge into the params in one transaction: a stop between two writes must not leave a state the next step can't continue from. */
  private saveWithParams(e: ExecutionRow, patch: Partial<ExecutionPatch>, params: Record<string, unknown>): ExecutionRow {
    const next = this.store.transaction(() => {
      this.setParams(e, params);
      return this.store.updateExecution(e.id, patch);
    });
    this.bus.publish({ type: "execution", execution: publicExecution(next) });
    return next;
  }

  /** Merges values into the execution's params (they are not part of the status patches). */
  /** Diagnostics only (the error's code and detail, how long it waited for the network): never fails the step that notes them. */
  private noteError(e: ExecutionRow, values: Record<string, unknown>): void {
    try {
      this.setParams(e, values);
    } catch {
      // A failed write here loses a detail, not money: the step's own outcome was already saved.
    }
  }

  private startSlicePause(e: ExecutionRow): void {
    const token = this.store.getExecution(e.id)?.params.slicedToken;
    if (e.strategyId && typeof token === "string") markSliceBought(this.store, e.strategyId, e.chain, token);
  }

  private setParams(e: ExecutionRow, values: Record<string, unknown>): void {
    const params = { ...this.store.getExecution(e.id)!.params, ...values };
    this.store.db.prepare("UPDATE executions SET params = ? WHERE id = ?").run(JSON.stringify(params), e.id);
  }

  /** Leaves out of the token's next quotes what refused this swap, and says what else its next try changes. */
  private noteRefusal(e: ExecutionRow, failure: ProgramFailure, count: number, onChain = false): RetryStep {
    const venues = Array.isArray(e.params.venues) ? e.params.venues.filter((v): v is string => typeof v === "string") : [];
    const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
    const step = nextStep(failure, count, venues, strategy?.slippageBps ?? Number(e.params.slippageBps ?? 100));
    if (e.assetOut) avoidVenues(this.store, e.chain, e.assetOut, step.avoid);
    const { kind, programId, code, name, venue } = failure;
    this.noteError(e, { swapFailure: { kind, programId, code, name, venue: venue ?? null, venues, onChain } satisfies SwapFailure });
    return step;
  }

  /** What one base unit of the chain's coin is worth in base units of `assetOut` (SwapQuoteRequest.outPerNative); null when either has no price. */
  private async outPerNative(chain: ChainKey, driver: ChainDriver, assetOut: string): Promise<number | null> {
    // Solana's network fee is the same few thousand lamports whatever the route: only EVM routes differ in gas.
    if (driver.kind !== "evm") return null;
    const unit = 10n ** 18n;
    const [coin, out] = await Promise.all([
      this.prices.valueUsd(chain, NATIVE, unit).catch(() => null),
      this.prices.valueUsd(chain, assetOut, unit).catch(() => null),
    ]);
    return coin !== null && out !== null && coin > 0 && out > 0 ? coin / out : null;
  }

  /**
   * What `amountIn` is worth of `assetOut` at prices of ours fresh enough for a limit, for the venues beside the pinned route (see
   * SwapQuoteRequest.fairOut). Not for a stock: its pools can be off its share price, where a market maker pays more than our own price.
   */
  private async fairOut(chain: ChainKey, driver: ChainDriver, assetIn: string, amountIn: bigint, assetOut: string): Promise<{ fairOut?: bigint }> {
    if (driver.directSkipsVenues?.() !== true || this.store.getToken(chain, assetOut)?.assetClass === "stock") return {};
    const unit = 10n ** 9n;
    const [inUsd, unitUsd] = await Promise.all([this.prices.limitValueUsd(chain, assetIn, amountIn), this.prices.limitValueUsd(chain, assetOut, unit)]).catch(
      () => [null, null],
    );
    if (inUsd === null || unitUsd === null || !(unitUsd > 0)) return {};
    const out = (inUsd / unitUsd) * 1e9;
    return Number.isFinite(out) && out >= 1 ? { fairOut: BigInt(Math.floor(out)) } : {};
  }

  private async outOfGas(e: ExecutionRow, driver: ChainDriver, error: string | null): Promise<boolean> {
    // A withdrawal of the chain's coin is short of the very coin it sends: its own amount (with the fee, or what a Solana account
    // must keep) is more than the wallet holds, and waiting for coin to arrive would keep it queued for ever. Not so for a vault,
    // whose operator pays the gas.
    if (e.kind === "withdraw" && e.assetIn === NATIVE && this.store.getWallet(e.walletId)?.keySource !== "contract") return false;
    // Nor an asset of a send of several: its fee was set apart when it was queued, and the coin of the send waits until it is over.
    if (isOwnersSend(e)) return false;
    const text = (error ?? "").toLowerCase();
    if (/insufficient(funds|lamports| funds)|insufficientfundsforrent|insufficientfundsforfee|"custom":1\b/.test(text)) return true;
    const wallet = this.store.getWallet(e.walletId);
    if (!wallet) return false;
    const reserve = BigInt(this.store.getSettings().gasReserve[e.chain] ?? CHAINS[e.chain].defaultGasReserve);
    const native = await driver.getBalance(wallet.address, NATIVE).catch(() => null);
    return native !== null && native < reserve / 4n;
  }

  private handleError(e: ExecutionRow, err: unknown): void {
    const message = errorMessage(err);
    if (!ACTIVE.includes(e.status)) {
      // Cancelled (or otherwise settled) while the step was running: an error must never bring it back to life.
      this.bus.logThrottled(`late:${e.id}`, 60_000, "warn", "executor.late", `${e.status} execution ${e.id}: ${message}`, { executionId: e.id });
      return;
    }
    if (IN_FLIGHT.includes(e.status)) {
      // Network trouble while tracking: keep the signed tx and try again shortly.
      this.save(e, { error: message, nextAttemptAt: Date.now() + 5_000 });
      this.bus.logThrottled(`track:${e.id}`, 60_000, "warn", "executor.track", `Tracking ${e.id}: ${message}`, { executionId: e.id });
      return;
    }
    if (err instanceof DeferError) {
      this.finish(e, { status: "skipped", error: message }, err.reason);
      this.applyHold(e, err.hold, err.reason);
      this.bus.log("info", "executor.skipped", message, { executionId: e.id, strategyId: e.strategyId });
      return;
    }
    if (err instanceof VaultLockedError) {
      // Locked between the quote and the signature: back to waiting, the attempt given back.
      this.save(e, { status: "pending", error: VAULT_WAIT, attempts: Math.max(0, e.attempts - 1), nextAttemptAt: Date.now() + VAULT_WAIT_MS });
      return;
    }
    if (err instanceof WaitForWalletError || err instanceof NotSignedError) {
      // Due at once, unless it says when: looked at again when a step of the wallet ends, or at the next tick.
      const wait = err instanceof WaitForWalletError ? err.waitMs : 10_000;
      this.save(e, { status: "pending", error: message, attempts: Math.max(0, e.attempts - 1), nextAttemptAt: Date.now() + wait });
      return;
    }
    if (err instanceof WaitForGasError) {
      // Not a failed attempt: retried every few minutes for as long as it takes, nothing is lost meanwhile.
      const row = this.save(e, { status: "pending", error: message, attempts: Math.max(0, e.attempts - 1), nextAttemptAt: Date.now() + GAS_WAIT_MS });
      this.noteError(row, { waitingFor: "gas" });
      this.bus.logThrottled(
        `gas:${e.walletId}`,
        30 * 60_000,
        "warn",
        "executor.gas",
        `${message}. Send a little ${CHAINS[e.chain].nativeSymbol} to the wallet.`,
        { executionId: e.id, walletId: e.walletId },
      );
      return;
    }
    if (err instanceof WaitForReserveError) {
      const row = this.save(e, { status: "pending", error: message, attempts: Math.max(0, e.attempts - 1), nextAttemptAt: Date.now() + RESERVE_WAIT_MS });
      this.noteError(row, { waitingFor: "reserve" });
      return;
    }
    if (err instanceof SkipError) {
      // A skip that gave money back to the pot (gas reserve, vault policy, …) pauses the strategy: planned again at once, the same
      // money would meet the same refusal every few seconds.
      if (this.finish(e, { status: "skipped", error: message }, message).returned > 0n) {
        this.applyHold(e, { scope: "strategy", cooldownMs: SKIP_COOLDOWN_MS }, message);
      }
      this.bus.log("info", "executor.skipped", message, { executionId: e.id, strategyId: e.strategyId });
      return;
    }
    const failure = classifyFailure(err);
    const normalized = normalizeError(err);
    // Nothing signed yet and the network is the problem: wait for it instead of spending an attempt (a withdrawal used to fail after
    // five RPC rate limits in a row, with nothing ever sent).
    // (An aggregator's outage keeps its own bounded attempts: its quotes are what a buy is, and the pot gets its money back sooner.)
    if (
      failure.class === "infrastructure" &&
      !(err instanceof JupiterError) &&
      e.txs.length === 0 &&
      (e.status === "pending" || e.status === "quoted") &&
      !(err instanceof PermanentError)
    ) {
      const since = typeof e.params.rpcWaitSince === "number" ? e.params.rpcWaitSince : Date.now();
      const waits = (typeof e.params.rpcWaits === "number" ? e.params.rpcWaits : 0) + 1;
      if (Date.now() - since < RPC_WAIT_WINDOW_MS) {
        // Only a wait the provider named: a limit without one is over in a second or two, not in the 30 s the message guesses.
        const wait = Math.max((normalized.serverRetryAfter ?? 0) * 1000, backoffMs(RPC_WAIT_BASE_MS, waits - 1, RETRY_CAP_MS));
        const row = this.save(e, {
          status: "pending",
          attempts: Math.max(0, e.attempts - 1),
          error: `Waiting for the network: ${normalized.message}`,
          nextAttemptAt: Date.now() + wait,
        });
        this.noteError(row, { rpcWaitSince: since, rpcWaits: waits, errorCode: normalized.code, errorDetail: normalized.detail });
        this.bus.logThrottled(`rpcwait:${e.chain}`, 5 * 60_000, "warn", "rpc.wait", `${CHAINS[e.chain].name} RPC: ${normalized.message}`, {
          executionId: e.id,
          code: normalized.code,
        });
        return;
      }
    }
    if (e.txs.length === 0) this.noteError(e, { errorCode: normalized.code, errorDetail: normalized.detail });
    const autoBuy = e.kind === "auto_buy" && isPotFunded(e) && e.assetOut !== null;
    // The market refused the swap: tried again within its window, each time differently (swap-retry.ts). Nothing was sent, so it is not
    // one of the attempts; only a buy that used those up on other failures stops earlier.
    let exhausted: RetryStep | null = null;
    if (err instanceof SwapSimulationError && failure.class === "market") {
      const prev = marketRetryOf(e.params);
      const strategy = e.strategyId ? this.store.getStrategy(e.strategyId) : null;
      const count = (prev?.count ?? 0) + 1;
      const until = prev?.until ?? Date.now() + retryWindowMs(strategy);
      const step = this.noteRefusal(e, err.failure, count);
      const nextAt = Date.now() + retryDelayMs(count);
      this.setParams(e, { marketRetry: { count, until, due: nextAt }, limitHit: step.limitHit ?? undefined, ...(step.smaller ? { smallerSlice: true } : {}) });
      if (nextAt <= until && e.attempts < MAX_ATTEMPTS) {
        this.save(e, { status: "pending", attempts: Math.max(0, e.attempts - 1), error: `${message} (retrying)`, nextAttemptAt: nextAt });
        this.bus.logThrottled(`retry:${e.id}`, 30_000, "warn", "executor.retry", `Try ${count} refused by the market: ${message}`, { executionId: e.id });
        return;
      }
      exhausted = step;
    }
    // The token itself can't be bought (no route, not tradable): asking again in a few seconds can't change that. The buy goes back
    // to the pot at once, the token is set aside with a growing wait, and the rest of the basket goes on.
    // A market failure (a swap's simulation failing on slippage or on a venue in its route) that outlived its window is the token's, too:
    // it waits with a growing delay instead of failing and pausing the whole strategy, whose next batch would plan the same buy again.
    const marketExhausted = exhausted !== null;
    if (autoBuy && !(err instanceof PermanentError) && ((failure.class === "asset" && !failure.retryable) || marketExhausted)) {
      const why: Record<string, string> = {
        not_tradable: "the token is not tradable",
        token_account: "a token account is not what the swap expects",
        swap_slippage: "the price kept moving past the quote",
        swap_route: "a venue in the route kept failing",
        swap_unknown: "the swap kept failing in simulation",
      };
      const reason = `${why[failure.code] ?? "no route"}: ${message}`;
      this.finish(e, { status: "skipped", error: `Deferred: ${reason}; returned to the pot` }, reason);
      this.applyHold(
        e,
        { scope: "asset", code: failure.code, class: failure.class, ...(exhausted?.limitHit ? { detail: { limitHit: exhausted.limitHit } } : {}) },
        reason,
      );
      this.bus.log("info", "executor.skipped", `Deferred: ${reason}`, { executionId: e.id, strategyId: e.strategyId });
      return;
    }
    if (err instanceof PermanentError || !failure.retryable || marketExhausted || e.attempts >= MAX_ATTEMPTS) {
      this.finish(e, { status: "failed", error: message }, message);
      if (autoBuy && err instanceof PermanentError && err.code) {
        this.applyHold(e, { scope: "asset", code: err.code, class: "asset" }, message);
      } else if (isPotFunded(e) && !(err instanceof PermanentError)) {
        // An outside service kept failing through every retry: the strategy pauses before it plans the money again.
        this.applyHold(e, { scope: "strategy", cooldownMs: EXHAUSTED_COOLDOWN_MS }, message);
      }
      this.bus.log("error", "executor.failed", message, { executionId: e.id, strategyId: e.strategyId });
      return;
    }
    const base = failure.class === "infrastructure" ? INFRA_RETRY_BASE_MS : RETRY_BASE_MS;
    const backoff = backoffMs(base, e.attempts, RETRY_CAP_MS);
    this.save(e, { status: "pending", error: `${message} (retrying)`, nextAttemptAt: Date.now() + backoff });
    this.bus.logThrottled(`retry:${e.id}`, 30_000, "warn", "executor.retry", `Attempt ${e.attempts} failed: ${message}`, { executionId: e.id });
  }

  /** Gives the pot back what the buy did not spend; a closed strategy's goes where its pot went. In the transaction that ends the buy. */
  private settle(e: ExecutionRow, reason: string): bigint {
    const { returned } = settleUnspent(this.store, e, reason);
    if (returned > 0n && e.strategyId) releaseClosedPot(this.store, e.strategyId);
    return returned;
  }

  /**
   * Moves a buy to its final status and, in the same database transaction, gives the pot back whatever it did not spend (see
   * settlement.ts). A stop between the two writes would otherwise leave the money returned while the buy can still run.
   */
  private finish(e: ExecutionRow, patch: Partial<ExecutionPatch>, reason: string): { row: ExecutionRow; returned: bigint } {
    let returned = 0n;
    const next = this.store.transaction(() => {
      const row = this.store.updateExecution(e.id, patch);
      returned = this.settle(row, reason);
      return row;
    });
    this.bus.publish({ type: "execution", execution: publicExecution(next) });
    if (returned > 0n && next.status !== "skipped") {
      this.bus.log("info", "executor.returned", `${next.kind} ${next.id}: ${returned} of ${next.assetIn} returned to the pot`, {
        executionId: next.id,
        strategyId: next.strategyId,
      });
    }
    return { row: next, returned };
  }

  /** What waits after a buy went back to the pot: its token (asset health) or the strategy (a cooldown of its batching). */
  private applyHold(e: ExecutionRow, hold: Hold, reason: string): void {
    if (hold.scope === "none") return;
    if (hold.scope === "asset") {
      if (!e.assetOut) return;
      const buyUsd = this.reserved.get(e.id)?.usd;
      // A conversion's refusal is about reaching its stock: the stock waits, never the hub asset every other buy of it uses.
      this.health.recordFailure(e.chain, conversionFor(e) ?? e.assetOut, {
        code: hold.code,
        class: hold.class,
        reason,
        ...(hold.untilMs !== undefined ? { untilMs: hold.untilMs } : {}),
        detail: { ...hold.detail, ...(buyUsd !== undefined ? { buyUsd } : {}) },
      });
      return;
    }
    if (!e.strategyId) return;
    // A strategy with lanes pauses the lane whose buy was refused (its chain), not the others: the daily cap is the strategy's.
    const strategy = hold.wide ? null : this.store.getStrategy(e.strategyId);
    const key = cooldownKey(e.strategyId, strategy && this.store.lanesOf(strategy).length > 0 ? e.chain : null);
    const current = this.store.getKv<{ until: number; reason: string }>(key);
    const until = Date.now() + hold.cooldownMs;
    if (!current || current.until < until) this.store.setKv(key, { until, reason });
  }

  private save(e: ExecutionRow, patch: Partial<ExecutionPatch>): ExecutionRow {
    const next = this.store.updateExecution(e.id, patch);
    this.bus.publish({ type: "execution", execution: publicExecution(next) });
    return next;
  }
}

/**
 * Whether a node may hold one of this in-flight execution's transactions: it was sent, or a send was tried (the node may have
 * taken it although the call failed). A transaction only signed and parked by the switches (emergency stop, live trading off) never
 * reached one: another execution of the wallet may still run, a withdrawal during the emergency stop included, and takes its nonce.
 */
export function mayBeSent(e: ExecutionRow): boolean {
  return e.status === "submitted" || e.txs.some((t) => t.state === "submitted" || (t.state === "signed" && t.sentAt !== undefined));
}

/**
 * Whether this record is the open transaction with that hash. The hash alone doesn't tell: a dropped transaction's nonce goes to the next
 * signature, and with the same fee and contents that one is the same byte for byte.
 */
function isOpen(t: TxRecord, hash: string): boolean {
  return t.signed.hash === hash && (t.state === "signed" || t.state === "submitted");
}

function openTx(e: ExecutionRow): TxRecord | undefined {
  return e.txs.find((t) => t.state === "signed" || t.state === "submitted");
}

/** A swap the market refused is tried again with a fresh quote; any other failed simulation is a broken trade. */
function simulationError(prefix: string, sim: SimulationResult): Error {
  const error = sim.error ?? "unknown error";
  return sim.failure ? new SwapSimulationError(prefix, error, sim.failure) : new PermanentError(`${prefix}: ${error}`, "simulation_failed");
}

function msToNextUtcDay(now = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
}

function isTransfer(e: ExecutionRow): boolean {
  return e.kind === "forward" || e.kind === "withdraw";
}

function isClose(e: ExecutionRow): boolean {
  return e.kind === "close_accounts";
}

function serialize(q: SwapQuote): unknown {
  return JSON.parse(JSON.stringify(q, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

/**
 * The limits an owner-confirmed conversion carries (engine/convert.ts): a fee share, a stock premium, and a floor on what an input
 * must yield (out per in, as the amounts it was confirmed with, so a smaller buy is held to the same price). Null for any other buy.
 */
function confirmedLimits(params: Record<string, unknown>): { maxFeePct?: number; maxPremiumPct?: number; floor?: { out: bigint; in: bigint } } | null {
  if (params.operation !== "convert_send") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const big = (v: unknown) => (typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : null);
  const out = big(params.floorOut);
  const input = big(params.floorIn);
  const maxFeePct = num(params.maxFeePct);
  const maxPremiumPct = num(params.maxPremiumPct);
  return {
    ...(maxFeePct !== undefined ? { maxFeePct } : {}),
    ...(maxPremiumPct !== undefined ? { maxPremiumPct } : {}),
    ...(out !== null && input !== null && input > 0n ? { floor: { out, in: input } } : {}),
  };
}
