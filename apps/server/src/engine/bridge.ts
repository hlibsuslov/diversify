import { coinText } from "./coin-text.ts";
import {
  BRIDGE_TRANSITIONS,
  CHAINS,
  movesOff,
  normalizeAsset,
  signingOff,
  type BridgeCapabilities,
  type BridgeOpCreate,
  type BridgeOpResolve,
  type BridgePlan,
  type BridgeState,
  type ChainKey,
} from "@diversify/shared";
import { errorMessage } from "../chains/registry.ts";
import { relayStable } from "../chains/relay/contracts.ts";
import { FeeOverCeiling, type ChainDriver, type PreparedTx } from "../chains/types.ts";
import type { Config } from "../config.ts";
import {
  approvalHolder,
  hastenAwaited,
  laneCreditNote,
  moveRetry,
  nonceHolder,
  bridgeHeldWallets,
  dueBridgeOps,
  getBridgeOp,
  hasInFlight,
  hasLaneApproval,
  policyHashOf,
  insertBridgeOp,
  transitionBridgeOp,
  type BridgeOpPatch,
  type BridgeOpRow,
  type BridgeTxRecord,
} from "../db/bridge-store.ts";
import type { Store, WalletRow } from "../db/store.ts";
import { backoffMs } from "../lib/backoff.ts";
import { TurnTimeoutError, walletTurn } from "../lib/wallet-turn.ts";
import { VaultLockedError, walletAad, type Vault } from "../vault/vault.ts";
import { BridgeRefusal, NodeBehind, SourceRefusal, type BridgeAdapter, type BridgeWallets } from "./bridge-cctp.ts";
import type { EventBus } from "../db/events.ts";
import { isRelayChain, LANE_SEND_MARGIN_SEC, payoutCeiling } from "./bridge-relay.ts";
import { Loop, loopFailed, oldestOf, type Pulse } from "./loop.ts";
import { bridgeClaims, laneClaims } from "./lane-claims.ts";
import { lanesHashNow } from "./lanes.ts";
import { neverLanded } from "./landing.ts";
import { hasMoveGas, laneBalance } from "./lane-gas.ts";
import { HELD_NOTE, ignoreLanePayout, releaseHeldDeposits } from "./lane-holds.ts";

/**
 * Bridge operations: one transfer of USDC from burn to delivery, kept as a persisted state machine (BRIDGE_TRANSITIONS).
 *
 * What it guarantees, and how:
 *  - Off by default and owner-only: nothing is created or started unless the owner turned `crossChain.enabled` on, and an
 *    operation starts only after the owner approved its exact plan hash. A bridge is never run by an agent's say-so.
 *  - Never atomic: the burn and the mint are two transactions on two chains. Each signed transaction is stored whole before it
 *    is sent; a restart re-sends or re-checks that same transaction and never signs the step a second time. A transaction
 *    whose status can't be read is read again, never replaced. A source step is signed again only when its earlier transaction
 *    was proven expired (three consecutive answers, spaced apart) and the burn itself was never in doubt.
 *  - After the burn is confirmed the operation can no longer fail: it finishes, or asks for recovery (the owner resumes it).
 *    Circle's message is held byte for byte against the burn before the attestation is used (chains/cctp/message.ts).
 *  - Nothing signs while live trading is off, the emergency stop is on, or the vault is locked; the wallet's turn is shared with
 *    the executor, so nonces stay ordered.
 *
 * Lane transfers (kind 'lane', docs/CHAIN_LANES.md) are the same machine, started by the lane funder under the owner's policy
 * (the flag, `autoLanes`, the caps) instead of a person's approval, and filled by a solver instead of attested and minted by us:
 * their adapter reads how it ended (`arrival`). The credits a lane transfer consumed return to the pot if it FAILs; its arrival (or
 * its refund) is credited once, in the same write that settles it.
 */

const POLL_MS = 15_000;
const POLL_SLOW_MS = 60_000;
const SLOW_AFTER_MS = 5 * 60_000;
const TRACK_MS = 5_000;
/**
 * A transaction just sent, and a transfer just paid for, are looked at this often for the first minute: a solver fills in seconds. One
 * request to Relay per look, 30 a minute per transfer of the 200 it allows (docs.relay.link/references/api/api-keys, 2026-12-22).
 */
const QUICK_MS = 2_000;
const QUICK_FOR_MS = 60_000;
const REBROADCAST_MS = 15_000;
/** A transfer that waits for another one's transaction to be mined before it signs looks again this often (a block on BNB Smart Chain is under a second, on Ethereum 12 s). */
const NONCE_WAIT_MS = 3_000;
/** A node that doesn't show a mined approval yet is asked again this soon: it is a block behind, not down. */
const NODE_BEHIND_MS = 2_000;
/** A sent transaction with a nonce that is still not mined after this long is told to the owner: it may wait for ever (stuckNote). */
const STUCK_AFTER_MS = 30 * 60_000;
const EXPIRY_CHECKS = 3;
const EXPIRY_GAP_MS = 15_000;
/** A check of a wallet's free money that holds its turn longer than this is given up (a hung RPC must not block withdrawals). */
const TURN_TIMEOUT_MS = 60_000;
const PHASE_DEADLINE_MS = 6 * 3_600_000;
/** A lane transfer that has not signed its money transaction this long after the funder made it is dropped (its quote is stale): the credits return to the pot. */
export const LANE_START_DEADLINE_MS = 10 * 60_000;
const DEFAULT_MAX_WAIT_SEC = 6 * 3_600;
const ERROR_BASE_MS = 5_000;
const ERROR_CAP_MS = 5 * 60_000;
/** Consecutive failed attempts after which an operation with money in transit stops and asks for the owner. */
const ATTEMPTS_BEFORE_RECOVERY = 12;
const RECEIVE_FAILURES_BEFORE_RECOVERY = 3;
const MAX_EXPIRED_SIGNINGS = 3;
const isSpent = (t: BridgeTxRecord): boolean => t.state === "failed" || t.state === "expired";

export class BridgeError extends Error {
  readonly code: string;
  readonly nextAction: string | null;
  constructor(code: string, message: string, nextAction: string | null = null) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.nextAction = nextAction;
  }
}

const minedAt = (height: bigint | undefined): { block?: string } => (height === undefined ? {} : { block: height.toString() });

/** Where the next transaction of a leg starts from: the block and the nonce of the last one of it that was mined. */
function lastMined(txs: BridgeTxRecord[]): { atBlock?: bigint; minNonce?: number } {
  const mined = txs.filter((t) => t.state === "confirmed").at(-1);
  if (!mined) return {};
  const nonce = mined.signed.validity.nonce;
  return { ...(mined.block === undefined ? {} : { atBlock: BigInt(mined.block) }), ...(nonce === undefined ? {} : { minNonce: nonce + 1 }) };
}

const SIGNING_OFF = { killSwitch: "the emergency stop is on", live: "live trading is off", vault: "the vault is locked" } as const;

/** A transaction that fails its simulation before anything was signed: nothing was sent, so it ends the operation only before the burn. */
class SimulationFailed extends Error {}

export interface BridgeDeps {
  store: Store;
  chains: { get(chain: ChainKey): ChainDriver; enabled(chain: ChainKey): boolean };
  vault: Pick<Vault, "unlocked" | "withSecret">;
  bus: Pick<EventBus, "log" | "logThrottled">;
  config: Pick<Config, "allowLive">;
  /** The adapter that plans manual bridges (CCTP). */
  adapter: BridgeAdapter;
  /** Further adapters whose operations the stepper carries on, each found by the id stored in the operation (Relay, for lane transfers). */
  adapters?: readonly BridgeAdapter[];
  /** What the wallet holds free of `asset`: its balance less every pot's claim, open trade and bridge, below zero when over-claimed. */
  freeBalance(wallet: WalletRow, asset: string): Promise<bigint>;
  /** How long a check of the free money may hold the wallet's turn before it is given up (default TURN_TIMEOUT_MS). */
  turnTimeoutMs?: number;
  /** The executor's wallet turn, so a bridge never signs on the same nonce sequence at the same time. */
  executor: {
    exclusive<T>(walletId: string, fn: () => Promise<T>): Promise<T | null>;
    inFlight(walletId: string): boolean;
    tick(): Promise<void>;
  };
  now?: () => number;
  /** A transfer ended with credits a pot can spend: the scheduler can plan now. */
  onCredited?: () => void;
  /** A transfer is paid for and will arrive on this chain: its deposits are worth looking at more often. */
  onAwaited?: (chain: ChainKey) => void;
  /** A lane transfer's deposit is proven never to have landed: its money is owed again and another transfer can start now. */
  onNeverLanded?: () => void;
}

type Side = "source" | "dest";
type Tracked =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "confirmed"; record: BridgeTxRecord; amountOut: bigint | null }
  | { kind: "failed"; record: BridgeTxRecord; fee: bigint | null; error: string }
  | { kind: "expired"; record: BridgeTxRecord };

export class BridgeEngine {
  private deps: BridgeDeps;
  private busy = new Map<string, number>();
  private loop: Loop | null = null;

  constructor(deps: BridgeDeps) {
    this.deps = deps;
  }

  private get store(): Store {
    return this.deps.store;
  }
  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
  /** The adapter that carries an operation: the one named in it. */
  private adapterOf(op: Pick<BridgeOpRow, "adapter">): BridgeAdapter {
    for (const a of [this.deps.adapter, ...(this.deps.adapters ?? [])]) if (a.id === op.adapter) return a;
    throw new BridgeError("no_adapter", `No adapter "${op.adapter}" is installed to carry this operation`);
  }

  // ------------------------------------------------------------------ loop

  start(intervalMs = 5_000): void {
    const failed = loopFailed(this.deps.bus, "bridge");
    // Not awaited: an operation whose step takes long holds up only itself (`busy`), and each step wakes the loop for its next one.
    this.loop = new Loop({
      every: intervalMs,
      run: () => {
        for (const step of this.startSteps()) step.catch(failed);
      },
      onError: failed,
    });
    this.loop.start();
  }

  stop(): void {
    this.loop?.stop();
  }

  /** Its last finished round and its oldest open step, epoch ms. */
  pulse(): Pulse {
    return { lastTickAt: this.loop?.endedAt || null, openSince: oldestOf(this.busy) };
  }

  async drain(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.busy.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  /** Wallets with a bridge transaction a node may hold: the executor starts nothing else on them. */
  walletsHeld(): Set<string> {
    return bridgeHeldWallets(this.store);
  }

  async tick(): Promise<void> {
    await Promise.all(this.startSteps());
  }

  /**
   * The monitor recorded a payment held on this wallet: the transfers that wait for one there read it now, not at their next poll.
   * No circle: a step never makes the monitor record anything, and a transfer Relay still calls pending goes back to its own pace.
   */
  arrivalSeen(walletId: string): void {
    if (hastenAwaited(this.store, walletId) > 0) this.loop?.wake();
  }

  private startSteps(): Promise<void>[] {
    const jobs: Promise<void>[] = [];
    for (const op of dueBridgeOps(this.store, this.now())) {
      if (this.busy.has(op.id)) continue;
      this.busy.set(op.id, Date.now());
      jobs.push(
        this.step(op).finally(() => {
          this.busy.delete(op.id);
          this.wakeFor(op);
        }),
      );
    }
    return jobs;
  }

  /** The loop comes back when the operation asked to be looked at, or at once when its step got somewhere; never for one that changed nothing. */
  private wakeFor(before: BridgeOpRow): void {
    let op: BridgeOpRow | null;
    try {
      op = getBridgeOp(this.store, before.id);
    } catch {
      return; // the database closed under a running step (shutdown)
    }
    if (!op) return;
    const txs = (o: BridgeOpRow) => JSON.stringify([o.sourceTxs, o.destTxs]);
    const waits = op.nextCheckAt - this.now();
    if (waits > 0 || op.state !== before.state || txs(op) !== txs(before)) this.loop?.wake(Math.max(0, waits));
  }

  /** Runs one operation for one step. Public for tests and for a manual nudge. */
  async step(op: BridgeOpRow): Promise<void> {
    try {
      switch (op.state) {
        case "APPROVED":
          return await this.stepApproved(op);
        case "SOURCE_SUBMITTED":
          return await this.stepSourceSubmitted(op);
        case "SOURCE_CONFIRMED":
          return this.stepSourceConfirmed(op);
        case "BRIDGE_PENDING":
          return await this.stepBridgePending(op);
        case "DESTINATION_RECEIVED":
          return this.stepDestinationReceived(op);
        case "DESTINATION_EXECUTION":
          return this.stepDestinationExecution(op);
        case "SETTLED":
          return this.move(op, ["SETTLED"], { state: "DELIVERED", note: "Delivered", nextCheckAt: 0 }, "info");
        default:
          return; // PLANNED, REQUOTE_REQUIRED, RECOVERY_REQUIRED wait for the owner; DELIVERED and FAILED are done.
      }
    } catch (err) {
      this.handleError(op.id, err);
    }
  }

  // ------------------------------------------------------------------ commands (the owner's)

  /** Plans a transfer: refuses everything that can be refused before a person is asked to approve it. */
  async create(input: BridgeOpCreate, by: string): Promise<BridgeOpRow> {
    const settings = this.store.getSettings();
    if (!settings.crossChain.enabled) {
      throw new BridgeError(
        "cross_chain_disabled",
        "Cross-chain execution is off",
        "The owner turns it on in Settings > Cross-chain; nothing else enables it.",
      );
    }
    const src = this.wallet(input.sourceWalletId);
    const dst = this.wallet(input.destWalletId);
    if (!src.enabled || !dst.enabled) throw new BridgeError("wallet_disabled", "A disabled wallet can't take part in a bridge");
    const support = this.deps.adapter.support(src.chain, dst.chain);
    if (!support.supported) throw new BridgeError("no_route", support.reason ?? "No route between these chains");
    if (!support.executable)
      throw new BridgeError("not_executable_yet", support.reason ?? "This route is plan-only", "Use the preview to plan it; bridge it by hand.");
    if (!src.secret || src.keySource === "contract") {
      throw new BridgeError(
        "cannot_sign",
        "The source wallet must hold its own key: a watch-only wallet or a vault contract can't burn",
        "Pick one of your own wallets.",
      );
    }
    if (input.buy && (!dst.secret || dst.keySource === "contract")) {
      throw new BridgeError(
        "cannot_sign",
        "The destination wallet must hold its own key to pay the purchase",
        "Bridge only, or pick a wallet that holds its key.",
      );
    }
    const sourceAsset = this.deps.adapter.assetOn(src.chain);
    const destAsset = this.deps.adapter.assetOn(dst.chain);
    if (!sourceAsset || !destAsset) throw new BridgeError("no_route", "No USDC on one of the chains");
    const amount = BigInt(input.amount);
    if (amount <= 0n) throw new BridgeError("bad_amount", "The amount must be above zero");
    await this.requireFree(src, sourceAsset, amount, null);
    const speed = input.speed ?? "standard";
    const quote = await this.deps.adapter.quote({ from: src.chain, to: dst.chain, amount, speed }).catch((err: unknown) => {
      if (err instanceof BridgeRefusal) throw new BridgeError("no_quote", err.message);
      throw err;
    });
    const feePct = (Number(quote.maxFee) / Number(amount)) * 100;
    if (feePct > settings.crossChain.maxBridgeFeePct) {
      throw new BridgeError(
        "fee_too_high",
        `The bridge fee ceiling is ${feePct.toFixed(3)}% of the amount, above your limit of ${settings.crossChain.maxBridgeFeePct}%`,
        "Bridge a standard transfer (no protocol fee), a larger amount, or raise the limit in Settings.",
      );
    }
    let buy: BridgePlan["buy"] = null;
    if (input.buy) {
      const token = normalizeAsset(dst.chain, input.buy.token);
      if (token === destAsset) throw new BridgeError("bad_buy", "The wanted token is the bridged USDC itself: bridge only");
      if (!this.store.getToken(dst.chain, token)) {
        throw new BridgeError(
          "not_in_catalog",
          `${token} is not in the catalog of ${CHAINS[dst.chain].name}`,
          "Find it with search_tokens, or have it imported first.",
        );
      }
      buy = { token, maxPriceImpactBps: input.buy.maxPriceImpactBps ?? 300, slippageBps: input.buy.slippageBps ?? 100 };
    }
    const plan: BridgePlan = {
      adapter: this.deps.adapter.id,
      speed,
      minFinalityThreshold: quote.minFinalityThreshold,
      maxFee: quote.maxFee.toString(),
      minReceive: (amount - quote.maxFee).toString(),
      buy,
      maxWaitSec: DEFAULT_MAX_WAIT_SEC,
    };
    const op = insertBridgeOp(this.store, {
      adapter: this.deps.adapter.id,
      sourceChain: src.chain,
      destChain: dst.chain,
      sourceWalletId: src.id,
      destWalletId: dst.id,
      recipient: normalizeAsset(dst.chain, dst.address),
      sourceAsset,
      destAsset,
      amount: amount.toString(),
      plan,
      createdBy: by,
    });
    this.deps.bus.log(
      "warn",
      "bridge.planned",
      `Bridge planned: ${coinText(this.store, src.chain, sourceAsset, amount)} ${src.chain} → ${dst.chain} (${speed})`,
      { operationId: op.id, by },
    );
    return op;
  }

  /** The owner approves this exact plan. Needs the flag, and a live engine: a bridge is never simulated. */
  async approve(id: string, planHash: string, by: string): Promise<BridgeOpRow> {
    const op = this.operation(id);
    // A lane transfer is approved per strategy (engine/lane-approval.ts), never as a manual bridge.
    if (op.kind === "lane") throw new BridgeError("not_manual", "A lane transfer is approved as its strategy's proposal");
    if (!this.store.getSettings().crossChain.enabled) throw new BridgeError("cross_chain_disabled", "Cross-chain execution is off");
    if (op.state !== "PLANNED") throw new BridgeError("bad_state", `The operation is ${op.state}; only a PLANNED one can be approved`);
    if (op.planHash !== planHash) throw new BridgeError("plan_changed", "The plan hash is not this operation's: read it again before approving");
    if (!(this.deps.config.allowLive && this.store.getSettings().tradingMode === "live")) {
      throw new BridgeError(
        "not_live",
        "Live trading is off: a bridge is never simulated, so it can't run in paper mode",
        "Turn live mode on first (owner, confirmation phrase, unlocked vault).",
      );
    }
    // What was free when it was planned may have been claimed since (a deposit credited to a pot, another bridge approved). Checked
    // and claimed (APPROVED counts as claimed, engine/lane-claims.ts) in the wallet's turn, like a withdrawal or a funding.
    const approved = await walletTurn(
      op.sourceWalletId,
      async (signal) => {
        await this.requireFree(this.wallet(op.sourceWalletId), op.sourceAsset, BigInt(op.amount), op.id);
        // Given up while it read (a hung RPC): the turn is someone else's now, so nothing is approved on what it read.
        if (signal.aborted) return null;
        return transitionBridgeOp(
          this.store,
          id,
          ["PLANNED"],
          {
            state: "APPROVED",
            approvedBy: by,
            approvedAt: new Date(this.now()).toISOString(),
            deadlineAt: new Date(this.now() + PHASE_DEADLINE_MS).toISOString(),
            note: "Approved: waiting to start",
            nextCheckAt: 0,
          },
          op,
        );
      },
      { timeoutMs: this.turnTimeoutMs() },
    ).catch((err: unknown) => {
      if (err instanceof TurnTimeoutError)
        throw new BridgeError("not_free", "The source wallet's free balance could not be read in time: nothing was approved", "Try again.");
      throw err;
    });
    if (!approved) throw new BridgeError("bad_state", "The operation changed while it was approved: read it again");
    this.deps.bus.log("warn", "bridge.approved", `Bridge ${id} approved by ${by}`, { operationId: id, planHash });
    return approved;
  }

  /** Stops an operation that has not sent anything. Once a transaction is signed it can only finish or ask for recovery. */
  cancel(id: string, by: string): BridgeOpRow {
    const op = this.operation(id);
    if (op.state !== "PLANNED" && op.state !== "APPROVED") {
      throw new BridgeError(
        "bad_state",
        `The operation is ${op.state}: transactions may already be sent, so it can't be cancelled`,
        "Let it finish, or ask for recovery.",
      );
    }
    const failed = transitionBridgeOp(this.store, id, [op.state], { state: "FAILED", error: "Cancelled by the owner; nothing was sent", note: null }, op);
    if (!failed) throw new BridgeError("bad_state", "The operation moved while it was cancelled: read it again");
    this.deps.bus.log("warn", "bridge.cancelled", `Bridge ${id} cancelled by ${by}`, { operationId: id });
    return failed;
  }

  /** After a recovery stop the owner has looked into: continue where it stopped. */
  resume(id: string, by: string): BridgeOpRow {
    const op = this.operation(id);
    if (op.state !== "RECOVERY_REQUIRED" || !op.resumeState) throw new BridgeError("bad_state", "Only an operation that asked for recovery can be resumed");
    const next = transitionBridgeOp(
      this.store,
      id,
      ["RECOVERY_REQUIRED"],
      {
        state: op.resumeState,
        error: null,
        note: `Resumed by ${by}`,
        resumeState: null,
        attempts: 0,
        nextCheckAt: 0,
        deadlineAt: new Date(this.now() + PHASE_DEADLINE_MS).toISOString(),
        destTxs: op.destTxs.map((t) => (isSpent(t) ? { ...t, beforeResume: true as const } : t)),
      },
      op,
    );
    if (!next) throw new BridgeError("bad_state", "The operation moved while it was resumed: read it again");
    this.deps.bus.log("warn", "bridge.resumed", `Bridge ${id} resumed by ${by} into ${op.resumeState}`, { operationId: id });
    return next;
  }

  /** The money is on the destination but the purchase wasn't made (too long, or it failed): buy again with the owner's go, or keep the USDC. */
  requote(id: string, input: { keep?: boolean; maxPriceImpactBps?: number; slippageBps?: number }, by: string): BridgeOpRow {
    const op = this.operation(id);
    if (op.state !== "REQUOTE_REQUIRED") throw new BridgeError("bad_state", "Only an operation waiting for a new quote can be re-quoted");
    if (input.keep || !op.plan.buy) {
      const kept = transitionBridgeOp(
        this.store,
        id,
        ["REQUOTE_REQUIRED"],
        {
          state: "SETTLED",
          note: `USDC kept on the destination wallet (${by})`,
          nextCheckAt: 0,
        },
        op,
      );
      if (!kept) throw new BridgeError("bad_state", "The operation moved: read it again");
      return kept;
    }
    const buy = {
      ...op.plan.buy,
      ...(input.maxPriceImpactBps !== undefined ? { maxPriceImpactBps: input.maxPriceImpactBps } : {}),
      ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
    };
    this.deps.bus.log("warn", "bridge.requote", `Bridge ${id} re-quoted by ${by}`, { operationId: id, buy });
    return this.startBuy(op, buy, ["REQUOTE_REQUIRED"]);
  }

  /**
   * The owner settles a lane transfer that stopped for them: what became of its money (BridgeOpResolve). A fill or a refund is
   * credited exactly as the stepper would have, from the deposit the monitor holds for it (named by its transaction; its own amount,
   * which the owner's must equal and which stays within what the transfer could pay), in one transaction that also releases the
   * deposits held for the transfer. A loss credits nothing. Either way the transfer is over: nothing is retried and nothing holds
   * the wallets any more.
   */
  resolveLane(id: string, input: BridgeOpResolve, by: string): BridgeOpRow {
    const op = this.operation(id);
    // Of a bridge the owner started, only whether its burn was ever sent can be open: no pot waits for its money.
    if ((op.kind !== "lane" && input.outcome !== "not_sent") || op.mode !== "live")
      throw new BridgeError("not_lane", "Only a lane transfer can be settled this way");
    if (op.state !== "RECOVERY_REQUIRED") throw new BridgeError("bad_state", `The transfer is ${op.state}; only one waiting for the owner can be settled`);
    if (input.outcome === "not_sent") {
      const money = op.sourceTxs.filter((t) => t.label === this.moneyLabel(op));
      if (op.resumeState !== "SOURCE_SUBMITTED" || money.some((t) => t.state === "confirmed"))
        throw new BridgeError("already_sent", `Its ${this.moneyLabel(op)} is on the chain: say what became of the money instead`);
      const failed = this.store.transaction(() => {
        const back = transitionBridgeOp(this.store, id, ["RECOVERY_REQUIRED"], { state: "SOURCE_SUBMITTED", resumeState: null }, op);
        return (
          back &&
          transitionBridgeOp(
            this.store,
            id,
            ["SOURCE_SUBMITTED"],
            {
              state: "FAILED",
              sourceTxs: back.sourceTxs.map((t) => (t.state === "confirmed" ? t : { ...t, state: "expired" })),
              error: `Settled by ${by}: the ${this.moneyLabel(op)} never landed. Nothing was ${this.past(op)}.`,
              note: null,
              nextCheckAt: 0,
            },
            back,
          )
        );
      });
      if (!failed) throw new BridgeError("bad_state", "The transfer moved while it was settled: read it again");
      this.deps.bus.log("warn", "bridge.resolve", `Transfer ${id} settled by ${by}: not sent`, { operationId: id, outcome: "not_sent" });
      return failed;
    }
    if (input.outcome === "lost") {
      const lost = this.store.transaction(() => {
        const next = transitionBridgeOp(
          this.store,
          id,
          ["RECOVERY_REQUIRED"],
          {
            state: "SETTLED",
            error: null,
            resumeState: null,
            note: `Settled by ${by}: the money is lost; nothing was credited`,
            nextCheckAt: 0,
          },
          op,
        );
        if (next) releaseHeldDeposits(this.store);
        return next;
      });
      if (!lost) throw new BridgeError("bad_state", "The transfer moved while it was settled: read it again");
      this.deps.bus.log("error", "bridge.resolved", `Bridge ${id} settled by ${by} as lost`, { operationId: id });
      return lost;
    }
    if (!input.amount || !input.txHash) throw new BridgeError("bad_request", "Say which transaction paid it and how much (the deposit the wallet shows)");
    const arrived = input.outcome === "arrived";
    const walletId = arrived ? op.destWalletId : op.sourceWalletId;
    const asset = arrived ? op.destAsset : op.sourceAsset;
    const deposit = this.store.db
      .prepare(
        "SELECT amount FROM deposits WHERE wallet_id = ? AND asset = ? AND status = 'pending' AND note = ? AND simulated = 0 AND LOWER(tx_hash) = LOWER(?) ORDER BY amount = ? DESC LIMIT 1",
      )
      .get(walletId, asset, HELD_NOTE, input.txHash, input.amount) as { amount: string } | undefined;
    if (!deposit)
      throw new BridgeError(
        "no_deposit",
        "No deposit held for this transfer has that transaction on that wallet",
        "Wait until the deposit scan has seen the money, then try again.",
      );
    if (BigInt(deposit.amount) !== BigInt(input.amount))
      throw new BridgeError("amount_mismatch", `The wallet recorded ${deposit.amount} for that transaction, not ${input.amount}`);
    const ceiling = payoutCeiling(op, arrived ? "fill" : "refund");
    if (BigInt(deposit.amount) > ceiling)
      throw new BridgeError("over_limit", `That deposit is ${deposit.amount}, more than this transfer could have paid (${ceiling})`);
    let done: boolean;
    try {
      done = this.creditLane(
        op,
        ["RECOVERY_REQUIRED"],
        arrived ? "dest" : "source",
        BigInt(deposit.amount),
        input.txHash,
        `Settled by ${by}: ${arrived ? "arrived" : "refunded"}`,
      );
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message))
        throw new BridgeError("payout_taken", "Another transfer has already been paid by that transaction");
      throw err;
    }
    if (!done) throw new BridgeError("bad_state", "The transfer moved while it was settled: read it again");
    this.deps.bus.log("error", "bridge.resolved", `Bridge ${id} settled by ${by} as ${input.outcome}`, { operationId: id, txHash: input.txHash });
    return this.operation(id);
  }

  private turnTimeoutMs(): number {
    return this.deps.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  }

  capabilities(): BridgeCapabilities {
    const chains = (Object.keys(CHAINS) as ChainKey[]).filter((c) => c !== "mock");
    const pairs = chains.flatMap((from) =>
      chains.filter((to) => to !== from && CHAINS[to].testnet === CHAINS[from].testnet).map((to) => ({ from, to, ...this.deps.adapter.support(from, to) })),
    );
    return {
      enabled: this.store.getSettings().crossChain.enabled,
      adapters: [{ id: this.deps.adapter.id, asset: "USDC", pairs }],
    };
  }

  // ------------------------------------------------------------------ steps

  private async stepApproved(op: BridgeOpRow): Promise<void> {
    if (op.deadlineAt && this.now() > Date.parse(op.deadlineAt)) {
      const error = op.note?.startsWith("Waiting") ? `Not started in time (${op.note}); nothing was sent` : "Not started in time; nothing was sent";
      return this.move(op, ["APPROVED"], { state: "FAILED", error }, "warn");
    }
    const blocked = this.startBlocker(op, true);
    if (blocked) return this.wait(op, `Waiting: ${blocked}`, 30_000);
    if (op.sourceTxs.length === 0) {
      // Before anything is signed the money must still be free: another strategy's pot is never spent by a bridge. Checked in the
      // wallet's turn, so a withdrawal or funding being queued from the same money is counted (from here on this op claims it).
      // A read that hangs gives the turn back and signs nothing: the operation waits and checks again.
      let short: bigint | null;
      try {
        short = await walletTurn(
          op.sourceWalletId,
          () => this.shortOfFree(this.wallet(op.sourceWalletId), op.sourceAsset, BigInt(op.amount), op.id, op.kind === "lane"),
          { timeoutMs: this.turnTimeoutMs() },
        );
      } catch (err) {
        if (err instanceof TurnTimeoutError) return this.wait(op, "Waiting: the source wallet's free balance could not be read in time", 60_000);
        throw err;
      }
      if (short !== null)
        return this.wait(
          op,
          `Waiting: only ${coinText(this.store, op.sourceChain, op.sourceAsset, short)} of ${coinText(this.store, op.sourceChain, op.sourceAsset, op.amount)} are free on the source wallet`,
          60_000,
        );
    }
    await this.signNextSource(op);
  }

  /** The amount the wallet lacks of free money for `amount`, or null when it has it. Money other bridges of the wallet have set aside doesn't count as free. */
  private async shortOfFree(wallet: WalletRow, asset: string, amount: bigint, exceptId: string | null, lane = false): Promise<bigint | null> {
    // A lane transfer's money is claimed by the transfer itself (its credits were consumed when it was made), so what has to be there
    // is the wallet's own balance, not the part no pot claims; other bridges' money is set aside from it. The free balance already
    // leaves out every open bridge's money (engine/lane-claims.ts), this one's included: its own share is added back.
    let available: bigint;
    if (lane) {
      available = await laneBalance(this.store, this.deps.chains.get(wallet.chain), wallet, asset, exceptId);
    } else {
      const own = (laneClaims(this.store, wallet.id).get(asset) ?? 0n) - (bridgeClaims(this.store, wallet.id, exceptId).get(asset) ?? 0n);
      available = (await this.deps.freeBalance(wallet, asset)) + own;
    }
    return available >= amount ? null : available > 0n ? available : 0n;
  }

  private async requireFree(wallet: WalletRow, asset: string, amount: bigint, exceptId: string | null): Promise<void> {
    const short = await this.shortOfFree(wallet, asset, amount, exceptId);
    if (short === null) return;
    throw new BridgeError(
      "not_free",
      `Only ${coinText(this.store, wallet.chain, asset, short)} are free on the source wallet (the rest is claimed by strategy pots, open trades or other bridges); ${coinText(this.store, wallet.chain, asset, amount)} were asked`,
      "Bridge less, or wait for the claims to clear. Another strategy's money is never moved.",
    );
  }

  /** Signs the next source transaction (an exact approval, then the burn) when nothing of the source leg is in flight. */
  private async signNextSource(op: BridgeOpRow): Promise<void> {
    const w = this.addresses(op);
    const driver = this.deps.chains.get(op.sourceChain);
    const done = await this.deps.executor.exclusive(op.sourceWalletId, async () => {
      if (this.deps.executor.inFlight(op.sourceWalletId)) return this.wait(op, "Waiting: another transaction of the source wallet is in flight", 10_000);
      // One transaction with a nonce at a time per wallet, over every bridge operation: the executor's turn knows only its own.
      const held = nonceHolder(this.store, op.sourceWalletId, op.id);
      if (held) return this.wait(op, `Waiting: the ${held.tx.label} of another transfer from this wallet is not mined yet`, NONCE_WAIT_MS);
      // One approval per coin and spender at a time: a second one would replace the allowance the first transfer's deposit needs.
      if (approvalHolder(this.store, op))
        return this.wait(op, "Waiting: another transfer of this coin from this wallet has its approval out and its deposit not mined yet", NONCE_WAIT_MS);
      if (!(await hasMoveGas(driver, w.source)))
        return this.wait(op, `Waiting for ${CHAINS[op.sourceChain].nativeSymbol} on the source wallet to pay network fees`, 60_000);
      const tx = await this.adapterOf(op)
        .nextSourceTx(op, w)
        .catch((err: unknown) => (err instanceof NodeBehind ? err : Promise.reject(err)));
      if (tx instanceof NodeBehind) return this.wait(op, tx.message, NODE_BEHIND_MS);
      if (!tx) return this.wait(op, null, TRACK_MS);
      await this.signAndStore(op, "source", tx, "SOURCE_SUBMITTED");
    });
    if (done === null) this.wait(op, "Waiting for the wallet's turn", 3_000);
  }

  private async stepSourceSubmitted(op: BridgeOpRow): Promise<void> {
    const money = this.adapterOf(op).moneyTxLabel;
    const tracked = await this.track(op, "source");
    const fresh = getBridgeOp(this.store, op.id) ?? op;
    // Another process signed one since `op` was read: this step knows nothing of it, so the next one starts from the row as it is.
    if (tracked.kind === "idle" && hasInFlight(fresh.sourceTxs)) return;
    switch (tracked.kind) {
      case "waiting":
        return this.waitForTx(fresh, "source", null);
      case "failed":
        // Reverted: nothing was burned (a revert undoes the burn), only the fee is gone. Marked in the same write that ends the
        // operation: a stop between the two would leave nothing in flight, and the step would be signed again.
        return this.move(
          fresh,
          ["SOURCE_SUBMITTED"],
          {
            sourceTxs: fresh.sourceTxs.map((t) =>
              t.signed.hash === tracked.record.signed.hash ? { ...t, state: "failed", ...(tracked.fee !== null ? { fee: tracked.fee.toString() } : {}) } : t,
            ),
            state: "FAILED",
            error: `${tracked.record.label} reverted on chain: ${tracked.error}. Nothing was ${this.past(fresh)}.`,
          },
          "error",
        );
      case "expired":
        if (tracked.record.label === money) {
          // A failed operation says that the money never left (a lane transfer gives its credits back to the pot), and "expired" alone, one
          // node's answer, doesn't show that.
          const record = fresh.sourceTxs.find((t) => t.signed.hash === tracked.record.signed.hash) ?? tracked.record;
          if ((record.sentAt !== undefined || record.state === "submitted") && !(await this.neverLanded(fresh, tracked.record)))
            return this.recover(
              this.markTx(fresh, "source", tracked.record.signed.hash, { expiredChecks: undefined, lastExpiredCheckAt: undefined }),
              "SOURCE_SUBMITTED",
              `The ${money} looks expired, but no node can prove yet that it never landed. It is checked again by itself`,
            );
          this.move(
            fresh,
            ["SOURCE_SUBMITTED"],
            {
              sourceTxs: fresh.sourceTxs.map((t) => (t.signed.hash === tracked.record.signed.hash ? { ...t, state: "expired" } : t)),
              state: "FAILED",
              error: `The ${money} was replaced by another transaction and can never be mined. Nothing was ${this.past(fresh)}.`,
            },
            "error",
          );
          // No circle: proving it takes the transaction's whole life and several checks, so the next one is a minute away at the least.
          if (fresh.kind === "lane") this.deps.onNeverLanded?.();
          return;
        }
        return this.wait(fresh, "The approval expired; signing it again", 1_000);
      case "confirmed":
        // The approval is mined: the money's transaction is signed in this step, after the same checks as in any other.
        return tracked.record.label === money ? this.afterBurn(fresh) : this.sourceIdle(fresh, money);
      case "idle":
        return this.sourceIdle(fresh, money);
    }
  }

  /** Nothing of the source leg is in flight: the operation goes on to its money's receipt, ends, waits for a switch, or signs its next transaction. */
  private async sourceIdle(fresh: BridgeOpRow, money: string): Promise<void> {
    if (fresh.sourceTxs.some((t) => t.label === money && t.state === "confirmed")) return this.afterBurn(fresh);
    if (fresh.sourceTxs.filter((t) => t.state === "expired").length >= MAX_EXPIRED_SIGNINGS) {
      return this.move(fresh, ["SOURCE_SUBMITTED"], { state: "FAILED", error: `Source transactions kept expiring; nothing was ${this.past(fresh)}.` }, "error");
    }
    // Reverted, but the end of the operation wasn't stored with it (a crash in an older version): it ends now, never signed again.
    const reverted = fresh.sourceTxs.find((t) => t.state === "failed");
    if (reverted)
      return this.move(
        fresh,
        ["SOURCE_SUBMITTED"],
        { state: "FAILED", error: `${reverted.label} reverted on chain. Nothing was ${this.past(fresh)}.` },
        "error",
      );
    // Dropped unsent, but the end of the transfer wasn't stored with it (a crash in an older version): it ends now, never signed again.
    // One that expired in tracking carries its checks, one that was sent its time.
    if (fresh.kind === "lane" && fresh.sourceTxs.some((t) => t.state === "expired" && t.sentAt === undefined && !t.expiredChecks))
      return this.move(fresh, ["SOURCE_SUBMITTED"], { state: "FAILED", error: "It was dropped before anything was sent. Nothing was deposited." }, "error");
    const blocked = this.startBlocker(fresh, true);
    // Nothing of the money is out: past its time the operation ends instead of waiting for gas, a switch or the wallet for ever.
    if (fresh.kind !== "lane" && fresh.deadlineAt && this.now() > Date.parse(fresh.deadlineAt)) {
      return this.move(
        fresh,
        ["SOURCE_SUBMITTED"],
        { state: "FAILED", error: `Not finished in time${blocked ? ` (${blocked})` : ""}; nothing was ${this.past(fresh)}.` },
        "warn",
      );
    }
    if (this.laneOrderExpiring(fresh)) {
      // Turning a switch off never strands money: with no deposit out and its order gone, the transfer ends and its credits return.
      return this.move(
        fresh,
        ["SOURCE_SUBMITTED"],
        { state: "FAILED", error: `Stopped (${blocked ?? fresh.note ?? "waiting"}) until its Relay order expired; nothing was deposited.` },
        "warn",
      );
    }
    if (blocked) return this.wait(fresh, `Waiting: ${blocked}`, 30_000);
    return this.signNextSource(fresh);
  }

  /** The burn is mined: its message is read and held against the plan before anything depends on it. */
  private async afterBurn(op: BridgeOpRow): Promise<void> {
    const adapter = this.adapterOf(op);
    const out = await adapter.readBurn(op, this.addresses(op));
    if (out.state === "pending" || out.state === "failed") return this.wait(op, `Reading the ${adapter.moneyTxLabel}'s receipt`, TRACK_MS);
    if (out.state === "mismatch") {
      return this.recover(op, "SOURCE_SUBMITTED", `The ${adapter.moneyTxLabel} is mined, but it is not what was planned: ${out.error}`);
    }
    this.move(
      op,
      ["SOURCE_SUBMITTED"],
      {
        state: "SOURCE_CONFIRMED",
        message: out.message,
        messageHash: out.messageHash,
        deadlineAt: new Date(this.now() + PHASE_DEADLINE_MS).toISOString(),
        note: adapter.arrival ? "Deposit confirmed; waiting for the fill" : "Burn confirmed; waiting for Circle's attestation",
        attempts: 0,
        error: null,
        nextCheckAt: 0,
      },
      "warn",
    );
  }

  private stepSourceConfirmed(op: BridgeOpRow): void {
    const filled = this.adapterOf(op).arrival !== undefined;
    this.move(op, ["SOURCE_CONFIRMED"], { state: "BRIDGE_PENDING", nextCheckAt: this.now() + (filled ? QUICK_MS : POLL_MS) }, "info");
    if (filled) this.deps.onAwaited?.(op.destChain);
  }

  private async stepBridgePending(op: BridgeOpRow): Promise<void> {
    const adapter = this.adapterOf(op);
    if (adapter.arrival) return this.stepArrival(op, adapter);
    const driver = this.deps.chains.get(op.destChain);
    // A receive that is in flight is followed first.
    const tracked = await this.track(op, "dest");
    const fresh = getBridgeOp(this.store, op.id) ?? op;
    if (tracked.kind === "waiting") return this.waitForTx(fresh, "dest", "Mint submitted on the destination");
    if (tracked.kind === "idle" && hasInFlight(fresh.destTxs)) return; // signed by another process since `op` was read
    if (tracked.kind === "confirmed") {
      // A measurement of nothing is not believed (the logs may be unreadable): the attested message says what the mint pays.
      const measured = tracked.amountOut !== null && tracked.amountOut > 0n ? tracked.amountOut : null;
      const minted = measured ?? (fresh.attestedMessage ? adapter.mintedFrom(fresh.attestedMessage) : BigInt(fresh.plan.minReceive));
      return this.move(
        fresh,
        ["BRIDGE_PENDING"],
        {
          state: "DESTINATION_RECEIVED",
          receivedAmount: minted.toString(),
          destTxHash: tracked.record.signed.hash,
          note: measured === null ? "Mint confirmed; the amount comes from the attested message" : "Mint confirmed",
          attempts: 0,
          nextCheckAt: 0,
        },
        "warn",
      );
    }
    // Attestation.
    let op2 = fresh;
    if (!op2.attestation) {
      if (op2.deadlineAt && this.now() > Date.parse(op2.deadlineAt)) {
        return this.recover(op2, "BRIDGE_PENDING", "No attestation from Circle by the deadline; the burn is mined, so the money is in transit");
      }
      const att = await adapter.attestation(op2, this.addresses(op2));
      if (att.state === "pending") {
        const waited = this.inTransitMs(op2, 0);
        return this.wait(op2, "Waiting for Circle's attestation", waited > SLOW_AFTER_MS ? POLL_SLOW_MS : POLL_MS);
      }
      if (att.state === "mismatch") return this.recover(op2, "BRIDGE_PENDING", `Circle's message is not the burn that was planned: ${att.error}`);
      const saved = transitionBridgeOp(
        this.store,
        op2.id,
        ["BRIDGE_PENDING"],
        {
          attestedMessage: att.message,
          attestation: att.attestation,
          nonce: att.nonce,
          note: "Attested; submitting the mint",
          nextCheckAt: 0,
        },
        op2,
      );
      if (!saved) return;
      op2 = saved;
    }
    // Someone else (anyone may relay) may have minted already, or an earlier receive of ours landed unseen.
    if (await adapter.isReceived(op2)) {
      const minted = adapter.mintedFrom(op2.attestedMessage!);
      return this.move(
        op2,
        ["BRIDGE_PENDING"],
        {
          state: "DESTINATION_RECEIVED",
          receivedAmount: minted.toString(),
          note: "The mint was already done by another relayer; the amount comes from the attested message",
          attempts: 0,
          nextCheckAt: 0,
        },
        "warn",
      );
    }
    const blocked = this.signingBlocker();
    if (blocked) return this.wait(op2, `Waiting: ${blocked}`, 30_000);
    const spent = op2.destTxs.filter((t) => isSpent(t) && !t.beforeResume).length;
    if (spent >= RECEIVE_FAILURES_BEFORE_RECOVERY) {
      return this.recover(op2, "BRIDGE_PENDING", `The mint transaction failed ${spent} times; the attestation stays valid, look at the destination chain`);
    }
    const w = this.addresses(op2);
    const done = await this.deps.executor.exclusive(op2.destWalletId, async () => {
      if (this.deps.executor.inFlight(op2.destWalletId)) return this.wait(op2, "Waiting: another transaction of the destination wallet is in flight", 10_000);
      if (!(await hasMoveGas(driver, w.dest)))
        return this.wait(op2, `Waiting for ${CHAINS[op2.destChain].nativeSymbol} on the destination wallet to pay for the mint`, 60_000);
      await this.signAndStore(op2, "dest", adapter.receiveTx(op2), "BRIDGE_PENDING");
    });
    if (done === null) this.wait(op2, "Waiting for the wallet's turn", 3_000);
  }

  private stepDestinationReceived(op: BridgeOpRow): void {
    if (op.kind === "lane") {
      this.creditLane(op, ["DESTINATION_RECEIVED"], "dest", BigInt(op.receivedAmount ?? "0"), op.destTxHash);
      return;
    }
    const buy = op.plan.buy;
    const approvedAt = op.approvedAt ? Date.parse(op.approvedAt) : this.now();
    if (!buy) {
      this.move(op, ["DESTINATION_RECEIVED"], { state: "SETTLED", note: "Bridge only: the USDC is on the destination wallet", nextCheckAt: 0 }, "warn");
    } else if (this.now() - approvedAt > op.plan.maxWaitSec * 1000) {
      const hours = Math.round(op.plan.maxWaitSec / 3600);
      const note = `The USDC arrived more than ${hours} h after approval: the plan is stale. Buy again with a fresh quote, or keep the USDC`;
      this.move(op, ["DESTINATION_RECEIVED"], { state: "REQUOTE_REQUIRED", note }, "warn");
    } else {
      this.startBuy(op, buy, ["DESTINATION_RECEIVED"]);
    }
  }

  /**
   * The purchase on the destination: a normal manual buy, so every guard of the executor applies. Created and linked in one transaction.
   * Always live, whatever the switch says now: the money moved for real, so with live off it fails and the owner is asked (REQUOTE_REQUIRED).
   */
  private startBuy(op: BridgeOpRow, buy: NonNullable<BridgePlan["buy"]>, from: readonly BridgeState[]): BridgeOpRow {
    const next = this.store.transaction(() => {
      const existing = this.store.db
        .prepare(
          "SELECT id FROM executions WHERE json_extract(params, '$.bridgeOpId') = ? AND status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted', 'held', 'confirmed') LIMIT 1",
        )
        .get(op.id) as { id: string } | undefined;
      const executionId =
        existing?.id ??
        this.store.insertExecution({
          kind: "manual_buy",
          mode: "live",
          status: "pending",
          chain: op.destChain,
          walletId: op.destWalletId,
          depositId: null,
          strategyId: null,
          parentId: null,
          assetIn: op.destAsset,
          assetOut: buy.token,
          amountIn: op.receivedAmount ?? op.plan.minReceive,
          toAddress: null,
          params: { slippageBps: buy.slippageBps, maxPriceImpactBps: buy.maxPriceImpactBps, bridgeOpId: op.id, runMode: "live" },
        })?.id;
      if (!executionId) throw new Error("The purchase could not be queued");
      const moved = transitionBridgeOp(
        this.store,
        op.id,
        from,
        {
          state: "DESTINATION_EXECUTION",
          buyExecutionId: executionId,
          note: "Buying on the destination",
          error: null,
          nextCheckAt: 0,
        },
        op,
      );
      if (!moved) throw new BridgeError("bad_state", "The operation moved: read it again");
      return moved;
    });
    this.deps.bus.log("warn", "bridge.buy", `Bridge ${op.id}: purchase queued on ${CHAINS[op.destChain].name}`, {
      operationId: op.id,
      executionId: next.buyExecutionId,
    });
    void this.deps.executor.tick();
    return next;
  }

  private stepDestinationExecution(op: BridgeOpRow): void {
    const e = op.buyExecutionId ? this.store.getExecution(op.buyExecutionId) : null;
    const from = ["DESTINATION_EXECUTION"] as const;
    if (!e) {
      this.move(op, from, { state: "REQUOTE_REQUIRED", note: "The purchase is gone; the USDC is on the destination wallet" }, "warn");
    } else if (e.status === "confirmed") {
      this.move(
        op,
        from,
        { state: "SETTLED", note: e.actualOut && e.assetOut ? `Bought: ${coinText(this.store, e.chain, e.assetOut, e.actualOut)}` : "Bought", nextCheckAt: 0 },
        "warn",
      );
    } else if (e.status === "failed" || e.status === "skipped" || e.status === "cancelled") {
      this.move(
        op,
        from,
        { state: "REQUOTE_REQUIRED", note: `The purchase ${e.status}${e.error ? `: ${e.error}` : ""}. The USDC is on the destination wallet` },
        "warn",
      );
    } else {
      this.wait(op, `Purchase ${e.status}`, 10_000);
    }
  }

  /** How long the money has been under way: since its burn or deposit was confirmed, which set the deadline (afterBurn). `updatedAt` moves with every look. */
  private inTransitMs(op: BridgeOpRow, unknown: number): number {
    return op.deadlineAt ? this.now() - (Date.parse(op.deadlineAt) - PHASE_DEADLINE_MS) : unknown;
  }

  // ------------------------------------------------------------------ lane transfers

  /** BRIDGE_PENDING of a transfer a solver fills: wait for the fill, or for the refund, as the destination and source wallets show them. */
  private async stepArrival(op: BridgeOpRow, adapter: BridgeAdapter): Promise<void> {
    const out = await adapter.arrival!(op, this.addresses(op));
    switch (out.state) {
      case "pending": {
        if (op.deadlineAt && this.now() > Date.parse(op.deadlineAt)) {
          return this.recover(op, "BRIDGE_PENDING", "Neither the fill nor a refund showed by the deadline; the deposit is mined, so the money is in transit");
        }
        const waited = this.inTransitMs(op, QUICK_FOR_MS);
        return this.wait(op, "Waiting for the fill", waited < QUICK_FOR_MS ? QUICK_MS : waited < SLOW_AFTER_MS ? POLL_MS : POLL_SLOW_MS);
      }
      case "arrived":
        return this.move(
          op,
          ["BRIDGE_PENDING"],
          { state: "DESTINATION_RECEIVED", receivedAmount: out.amount.toString(), destTxHash: out.txHash, note: "Filled", attempts: 0, nextCheckAt: 0 },
          "warn",
        );
      case "refunded":
        this.creditLane(op, ["BRIDGE_PENDING"], "source", out.amount, out.txHash);
        return;
      case "mismatch":
        return this.recover(op, "BRIDGE_PENDING", out.error);
    }
  }

  /**
   * Ends a lane transfer: settles it and credits what it paid, in one write. An arrival is credited on the destination wallet (free to
   * spend there); a refund on the source wallet, owed to the destination lane again. One credit per transfer (transferred_from is
   * unique), so a restart or a second step can never credit it twice. The transaction that paid is not a deposit, and the deposits
   * held while it was under way are released.
   */
  private creditLane(
    op: BridgeOpRow,
    from: readonly BridgeState[],
    side: "dest" | "source",
    amount: bigint,
    txHash: string | null,
    noteOverride?: string,
  ): boolean {
    if (!op.strategyId) throw new BridgeError("bad_operation", "A lane transfer names no strategy");
    const wallet = this.wallet(side === "dest" ? op.destWalletId : op.sourceWalletId);
    const asset = side === "dest" ? op.destAsset : op.sourceAsset;
    // A refund is owed to the destination lane again only while the strategy moves money between chains (ADR 0011).
    const owedAgain = this.store.getStrategy(op.strategyId)?.laneTransfers !== false;
    const refunded = owedAgain ? "Refunded: owed to the destination lane again" : "Refunded: it stays on the lane it came from";
    const note = noteOverride ?? (side === "dest" ? "Filled: credited to the destination lane" : refunded);
    const moved = this.store.transaction(() => {
      const next = transitionBridgeOp(
        this.store,
        op.id,
        from,
        {
          state: "SETTLED",
          receivedAmount: amount.toString(),
          ...(txHash ? { destTxHash: txHash } : {}),
          // Settled by the owner: the stop that asked for them is over.
          ...(op.state === "RECOVERY_REQUIRED" ? { error: null, resumeState: null } : {}),
          note,
          attempts: 0,
          nextCheckAt: 0,
        },
        op,
      );
      if (!next) return false;
      this.store.addCredit({
        strategyId: op.strategyId!,
        walletId: wallet.id,
        depositId: null,
        asset,
        amount: amount.toString(),
        simulated: op.mode === "paper",
        reservedForLane: side === "dest" || !owedAgain ? null : op.destChain,
        transferredFrom: op.id,
        // Lasts when the transfer's own note is written over: a refund the owner settled by hand is not one Relay sent back by itself.
        note: laneCreditNote(op.id, noteOverride !== undefined),
      });
      if (txHash) ignoreLanePayout(this.store, wallet.id, asset, txHash, amount, op.id);
      releaseHeldDeposits(this.store);
      return true;
    });
    if (moved) {
      this.deps.bus.log("warn", "bridge.state", `Bridge ${op.id}: ${op.state} → SETTLED`, { operationId: op.id, state: "SETTLED", note });
      if (side === "source" && noteOverride === undefined) this.tellShortRefund(op, amount);
      this.deps.onCredited?.();
    }
    return moved;
  }

  /**
   * A refund gives back what was sent less the refund's own gas (docs.relay.link, Refunds, read 2026-12-22). One that is short by more
   * than the whole transfer was quoted to cost is credited as it came, and the owner is told: it is their money that is missing.
   */
  private tellShortRefund(op: BridgeOpRow, refunded: bigint): void {
    const quote = op.plan.lane?.quote;
    const decimals = isRelayChain(op.sourceChain) ? relayStable(op.sourceChain, op.sourceAsset)?.decimals : undefined;
    const quoted = quote?.costUsd === undefined || decimals === undefined ? BigInt(op.plan.maxFee) : BigInt(Math.ceil(quote.costUsd * 10 ** decimals));
    const short = BigInt(op.amount) - refunded;
    if (short <= quoted) return;
    const coins = (n: bigint) => coinText(this.store, op.sourceChain, op.sourceAsset, n);
    this.deps.bus.log(
      "error",
      "lanes.refund_short",
      `Relay refunded ${coins(refunded)} of ${coins(BigInt(op.amount))}: ${coins(short)} less, more than the transfer was quoted to cost`,
      { operationId: op.id, strategyId: op.strategyId, refunded: refunded.toString(), sent: op.amount, short: short.toString() },
    );
  }

  // ------------------------------------------------------------------ signing and tracking

  /** Signs `tx` with the wallet's key and stores it, whole, in the same write that moves the operation; then sends it. */
  private async signAndStore(op: BridgeOpRow, side: Side, tx: PreparedTx, to: BridgeState): Promise<void> {
    const wallet = this.wallet(side === "source" ? op.sourceWalletId : op.destWalletId);
    const driver = this.deps.chains.get(wallet.chain);
    // The transaction after one of ours that has a receipt is read at that block and signed above that nonce: a node a block behind
    // would show the state from before it, and count its nonce as still free.
    const after = side === "source" && tx.dependsOnPrevious ? lastMined(op.sourceTxs) : {};
    const sim = await driver.simulate(tx, wallet.address, after.atBlock === undefined ? undefined : { atBlock: after.atBlock });
    if (!sim.ok) {
      if (side === "source") throw new SimulationFailed(`Simulation failed (${tx.label}): ${sim.error}`);
      throw new Error(`Simulation failed (${tx.label}): ${sim.error}`);
    }
    // Last look before the key is used: the flag and switches may have changed while the simulation ran, or another move won.
    // The source leg is the one that puts money in transit: it needs the owner's flag. The mint that finishes it needs only the switches.
    const blocked = side === "source" ? this.startBlocker(op, true) : this.signingBlocker();
    if (blocked) return void this.wait(op, `Waiting: ${blocked}`, 30_000);
    if (getBridgeOp(this.store, op.id)?.state !== op.state) return;
    if (!wallet.secret) throw new BridgeError("cannot_sign", "The wallet holds no key");
    let late: string | null = null;
    const signing = this.deps.vault.withSecret(wallet.secret, walletAad(wallet), (key) =>
      driver.sign(tx, key, {
        feeLevel: "standard",
        ...after,
        ...(tx.maxFee === undefined ? {} : { maxFee: tx.maxFee }),
        // sign() reads the nonce and the gas first: a switch turned off meanwhile still stops the key.
        beforeSign: () => {
          late = side === "source" ? this.startBlocker(op, true) : this.signingBlocker();
          if (!late && tx.signBy !== undefined && this.now() > tx.signBy) late = "its price or quote grew old while the chain answered; it is checked again";
          if (late) throw new Error(`Not signed: ${late}`);
        },
      }),
    );
    const signed = await signing.catch((err: unknown) => {
      if (err instanceof FeeOverCeiling) late = err.message;
      if (late) return null;
      throw err;
    });
    if (!signed) return void this.wait(op, `Waiting: ${late}`, 30_000);
    const record: BridgeTxRecord = { label: tx.label, signed, state: "signed" };
    const patch: BridgeOpPatch =
      side === "source"
        ? { sourceTxs: [...op.sourceTxs, record], ...(tx.label === this.adapterOf(op).moneyTxLabel ? { sourceTxHash: signed.hash } : {}) }
        : { destTxs: [...op.destTxs, record], destTxHash: signed.hash };
    // The raw transaction is the recovery point: stored before it is sent.
    // Null when another process signed one since this row was read: writing ours would erase a transaction that may be out there.
    const stored = transitionBridgeOp(
      this.store,
      op.id,
      [op.state],
      { ...patch, state: to, attempts: 0, error: null, note: `${tx.label} signed`, nextCheckAt: 0 },
      op,
    );
    if (!stored) return;
    this.deps.bus.log("warn", "bridge.signed", `Bridge ${op.id}: ${tx.label} signed ${signed.hash}`, {
      operationId: op.id,
      chain: wallet.chain,
      txHash: signed.hash,
    });
    await this.send(stored, side, record);
  }

  private async send(op: BridgeOpRow, side: Side, record: BridgeTxRecord): Promise<void> {
    const driver = this.deps.chains.get(side === "source" ? op.sourceChain : op.destChain);
    if (record.state === "signed") {
      // First send: the switches are checked again (the emergency stop may have gone on since the signature). The transaction waits, signed.
      // An unsent transaction whose order has expired is dropped first, whatever the switches say: waiting for them would strand its money.
      if (record.sentAt === undefined && (await this.dropUnsent(op, side, record))) return;
      const blocked = side === "source" ? this.startBlocker(op, false) : this.signingBlocker();
      if (blocked) return void this.wait(op, `Signed, not sent: ${blocked}`, 10_000);
      // From the first attempt on a node may hold it, whatever the call answers: the mark is stored before the call.
      // Only the engine whose mark is stored sends: one that lost it (dropped or marked by another process) leaves the row to the next step.
      if (record.sentAt === undefined) {
        const marked = this.claimUnsent(op, side, record, { sentAt: this.now() });
        if (!marked) return;
        op = marked;
      }
    }
    await driver.broadcast(record.signed);
    this.markTx(op, side, record.signed.hash, { state: "submitted", lastBroadcastAt: this.now() });
  }

  /**
   * A lane transfer's transaction that was signed and never sent (a switch was off when it was signed), whose Relay order has expired or
   * is about to: sent now, a deposit could land after the order's deadline, and an approval would pay for nothing and leave the
   * contract an allowance. It is dropped only when it is certain it never left: no send was
   * ever tried (`sentAt` is written before the first one), and the chain still shows its nonce unused (or taken by another
   * transaction, which can only mean it can never be mined). The transfer then ends FAILED and its credits return to the pot.
   *
   * The same once the owner turned the strategy's moves off or disabled the source wallet (of any bridge): kept, it would hold its
   * nonce, its money and the wallet's turn for a move nobody wants. Dropped, its bytes are never sent, so the nonce is simply the next transaction's.
   */
  private async dropUnsent(op: BridgeOpRow, side: Side, record: BridgeTxRecord): Promise<boolean> {
    if (side !== "source" || record.sentAt !== undefined) return false;
    const disabled = !this.wallet(op.sourceWalletId).enabled;
    if (!disabled && (op.kind !== "lane" || !op.plan.lane)) return false;
    const off = op.kind === "lane" && (op.strategyId ? this.store.getStrategy(op.strategyId) : null)?.laneTransfers === false;
    if (!disabled && !off && !this.laneOrderExpiring(op)) return false;
    const status = await this.deps.chains.get(op.sourceChain).getTxStatus(record.signed);
    if (status.state !== "pending" && status.state !== "expired") return false;
    const error = disabled
      ? `The source wallet was disabled before the ${record.label} was sent. Nothing was ${this.past(op)}.`
      : off
        ? `Moves between chains were turned off before the ${record.label} was sent. Nothing was deposited.`
        : `The ${record.label} was signed but never sent, and its Relay order has expired. Nothing was deposited.`;
    if (this.claimUnsent(op, side, record, { state: "expired" }, { state: "FAILED", error }))
      this.deps.bus.log(this.failLevel(op.id, "error"), "bridge.state", `Bridge ${op.id}: ${op.state} → FAILED`, {
        operationId: op.id,
        state: "FAILED",
        note: error,
      });
    // Lost: another process has marked it as sent (or ended it) since this row was read. The next step reads what is true now.
    return true;
  }

  /**
   * First send or drop of a signed transaction: one compare-and-set on the stored row, so of two engines (a process that froze past its
   * lock and woke up) only one decides, and money is never freed under a transaction the other has sent. Null: it was decided already.
   */
  private claimUnsent(op: BridgeOpRow, side: Side, record: BridgeTxRecord, change: Partial<BridgeTxRecord>, patch: BridgeOpPatch = {}): BridgeOpRow | null {
    const key = side === "source" ? "sourceTxs" : "destTxs";
    return this.store.transaction(() => {
      const txs = getBridgeOp(this.store, op.id)?.[key] ?? [];
      const mine = txs.find((t) => t.signed.hash === record.signed.hash && t.state === "signed" && t.sentAt === undefined);
      if (!mine) return null;
      return transitionBridgeOp(this.store, op.id, [op.state], { ...patch, [key]: txs.map((t) => (t === mine ? { ...t, ...change } : t)) });
    });
  }

  /** Notes what became of a transaction still followed; one that another process has already settled keeps its end. */
  private markTx(op: BridgeOpRow, side: Side, hash: string, change: Partial<BridgeTxRecord>): BridgeOpRow {
    const key = side === "source" ? "sourceTxs" : "destTxs";
    return this.store.transaction(() => {
      const current = getBridgeOp(this.store, op.id) ?? op;
      const txs = current[key].map((t) => (t.signed.hash === hash && hasInFlight([t]) ? { ...t, ...change } : t));
      return transitionBridgeOp(this.store, op.id, [current.state], { [key]: txs }) ?? current;
    });
  }

  /** Follows the first transaction of a leg that is signed or sent: re-sends it, or reads what became of it. Never signs. */
  private async track(op: BridgeOpRow, side: Side): Promise<Tracked> {
    const txs = side === "source" ? op.sourceTxs : op.destTxs;
    const record = txs.find((t) => t.state === "signed" || t.state === "submitted");
    if (!record) return { kind: "idle" };
    const chain = side === "source" ? op.sourceChain : op.destChain;
    const driver = this.deps.chains.get(chain);
    const status = await driver.getTxStatus(record.signed, side === "dest" ? { owner: op.recipient, asset: op.destAsset } : undefined);
    if (status.state !== "expired" && record.expiredChecks) {
      this.markTx(op, side, record.signed.hash, { expiredChecks: undefined, lastExpiredCheckAt: undefined });
    }
    if (status.state === "pending") {
      if (record.state === "signed") await this.send(op, side, record);
      else if (this.now() - (record.lastBroadcastAt ?? 0) > REBROADCAST_MS) await this.send(op, side, record).catch(() => undefined);
      return { kind: "waiting" };
    }
    if (status.state === "expired") {
      // One "expired" proves little: nodes behind one balancer disagree for seconds. It counts only when it repeats, spaced apart.
      const last = record.lastExpiredCheckAt ?? 0;
      if (this.now() - last < EXPIRY_GAP_MS) return { kind: "waiting" };
      const seen = (record.expiredChecks ?? 0) + 1;
      if (seen < EXPIRY_CHECKS) {
        this.markTx(op, side, record.signed.hash, { expiredChecks: seen, lastExpiredCheckAt: this.now() });
        return { kind: "waiting" };
      }
      // The money's own transaction is marked in the same write that ends the operation (stepSourceSubmitted): a stop between the two
      // would leave it with nothing in flight, and it would be signed again.
      if (side === "source" && record.label === this.moneyLabel(op)) return { kind: "expired", record };
      this.markTx(op, side, record.signed.hash, { state: "expired", expiredChecks: seen, lastExpiredCheckAt: this.now() });
      return { kind: "expired", record };
    }
    if (status.state === "failed") {
      // As with an expired one: a source transaction's revert is stored in the write that ends the operation.
      if (side === "source") return { kind: "failed", record, fee: status.fee, error: status.error };
      this.markTx(op, side, record.signed.hash, { state: "failed", ...(status.fee !== null ? { fee: status.fee.toString() } : {}) });
      return { kind: "failed", record, fee: status.fee, error: status.error };
    }
    this.markTx(op, side, record.signed.hash, {
      state: "confirmed",
      fee: status.fee.toString(),
      amountOut: status.amountOut?.toString() ?? null,
      ...minedAt(status.height),
      minedSeenAt: this.now(),
    });
    return { kind: "confirmed", record, amountOut: status.amountOut };
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Starting a new bridge needs the owner's flag and the switches; finishing one already underway needs only the switches.
   * `signing`: a new signature is about to be made. ADR 0005 holds every new signature of a live lane transfer (the first and the
   * deposit after a stored approve alike) unless the strategy's switch is on and the owner approved its CURRENT lanes and policy;
   * a transaction that a node may hold is always sent again, whatever these say; one never sent is dropped when the strategy's switch goes
   * off or its source wallet is disabled (dropUnsent).
   */
  private startBlocker(op: Pick<BridgeOpRow, "kind" | "strategyId" | "mode" | "sourceWalletId">, signing: boolean): string | null {
    const cc = this.store.getSettings().crossChain;
    const flag = movesOff(cc, op.kind === "lane");
    if (flag) return flag === "crossChain" ? "cross-chain execution is off (Settings)" : "automatic lane transfers are off (Settings)";
    // The funder starts transfers for active strategies only; one closed after that signs nothing more (lifecycle.ts waits for it).
    const strategy = op.kind === "lane" && op.strategyId ? this.store.getStrategy(op.strategyId) : null;
    if (op.kind === "lane" && strategy?.lifecycle !== "active") return "the strategy is not active";
    // Asked for a signature only: one never sent is dropped (dropUnsent), and one whose send was tried goes out again.
    if (signing && !this.wallet(op.sourceWalletId).enabled) return "the source wallet is disabled";
    const blocked = this.signingBlocker();
    if (blocked) return blocked;
    if (strategy && signing) {
      if (!strategy.laneTransfers) return "moves between chains are off for this strategy";
      // Read now, not from the plan: limits changed or a lane added after the transfer was made need the owner's approval again.
      const lanesHash = lanesHashNow(this.store, strategy);
      if (op.mode !== "paper" && !hasLaneApproval(this.store, strategy.id, lanesHash, policyHashOf(cc, "live")))
        return "waits for the owner's approval of this strategy's transfers";
    }
    return null;
  }

  /** A lane transfer whose Relay order expires within the send margin: nothing may be signed or sent for it any more. */
  private laneOrderExpiring(op: BridgeOpRow): boolean {
    const lane = op.plan.lane;
    return op.kind === "lane" && lane !== undefined && this.now() / 1000 >= lane.quote.expiresAt - LANE_SEND_MARGIN_SEC;
  }

  private neverLanded(op: BridgeOpRow, record: BridgeTxRecord): Promise<boolean> {
    return neverLanded(this.store, this.deps.chains.get(op.sourceChain), this.wallet(op.sourceWalletId), record.signed);
  }

  /** The label of the transaction that moves this operation's money; the burn's when its adapter is not installed (the error path must not throw). */
  private moneyLabel(op: Pick<BridgeOpRow, "adapter">): "burn" | "deposit" {
    try {
      return this.adapterOf(op).moneyTxLabel;
    } catch {
      return "burn";
    }
  }

  /** What a source transaction of this operation does to the money, for what the log says when nothing did it. */
  private past(op: Pick<BridgeOpRow, "adapter">): string {
    return this.moneyLabel(op) === "burn" ? "burned" : "deposited";
  }

  private signingBlocker(): string | null {
    const off = signingOff(this.store.getSettings(), { allowLive: this.deps.config.allowLive, vaultUnlocked: this.deps.vault.unlocked });
    return off ? SIGNING_OFF[off] : null;
  }

  private operation(id: string): BridgeOpRow {
    const op = getBridgeOp(this.store, id);
    if (!op) throw new BridgeError("not_found", "Bridge operation not found");
    return op;
  }

  private wallet(id: string): WalletRow {
    const w = this.store.getWallet(id);
    if (!w) throw new BridgeError("wallet_missing", "Wallet not found", "A bridge keeps its wallets: restore or re-add it, then resume.");
    return w;
  }

  private addresses(op: BridgeOpRow): BridgeWallets {
    return { source: this.wallet(op.sourceWalletId).address, dest: this.wallet(op.destWalletId).address };
  }

  /**
   * A transaction in the network's hands. One with a nonce may stay there for ever: priced when it was signed, it is mined only once the
   * network asks no more than its ceiling, and nothing here replaces it (a signed transaction is never re-signed, AGENTS.md money
   * rule 1). Its wallet and its money stay held, so the owner is told what holds them and how to end it.
   */
  private waitForTx(op: BridgeOpRow, side: Side, note: string | null): void {
    const tx = (side === "source" ? op.sourceTxs : op.destTxs).find((t) => t.state === "submitted" && t.sentAt !== undefined);
    const nonce = tx?.signed.validity.nonce;
    if (!tx || nonce === undefined || this.now() - tx.sentAt! < STUCK_AFTER_MS) {
      this.wait(op, note, tx && this.now() - tx.sentAt! < QUICK_FOR_MS ? QUICK_MS : TRACK_MS);
      return;
    }
    const chain = side === "source" ? op.sourceChain : op.destChain;
    transitionBridgeOp(this.store, op.id, [op.state], {
      note: `The ${tx.label} is not mined after ${STUCK_AFTER_MS / 60_000} minutes, most likely because network fees rose above what it may pay. It goes through by itself when they fall; until then this wallet sends nothing else. To end it sooner, send 0 ${CHAINS[chain].nativeSymbol} from this wallet to itself with nonce ${nonce} and a higher fee`,
      error: null,
      nextCheckAt: this.now() + TRACK_MS,
    });
  }

  /** Same state: records a note and when to look again. */
  private wait(op: BridgeOpRow, note: string | null, ms: number): void {
    transitionBridgeOp(this.store, op.id, [op.state], { ...(note !== null ? { note } : {}), nextCheckAt: this.now() + ms });
  }

  /** A transfer the engine starts again by itself, with nothing lost, is no error. */
  private failLevel<L extends "info" | "warn" | "error">(id: string, level: L): L | "warn" {
    const op = getBridgeOp(this.store, id);
    return level === "error" && op && moveRetry(this.store, op) ? "warn" : level;
  }

  private move(op: BridgeOpRow, from: readonly BridgeState[], patch: BridgeOpPatch, level: "info" | "warn" | "error"): void {
    const next = transitionBridgeOp(this.store, op.id, from, patch, op);
    if (next && patch.state && patch.state !== op.state) {
      this.deps.bus.log(patch.state === "FAILED" ? this.failLevel(op.id, level) : level, "bridge.state", `Bridge ${op.id}: ${op.state} → ${patch.state}`, {
        operationId: op.id,
        state: patch.state,
        note: patch.note ?? patch.error ?? null,
      });
    }
  }

  private recover(op: BridgeOpRow, resume: BridgeState, reason: string): void {
    this.move(
      op,
      [op.state],
      { state: "RECOVERY_REQUIRED", resumeState: resume, error: reason, note: "Needs the owner: money may be in transit", nextCheckAt: 0 },
      "error",
    );
  }

  private handleError(id: string, err: unknown): void {
    let op: BridgeOpRow | null;
    try {
      op = getBridgeOp(this.store, id);
    } catch {
      return; // the database closed under a running step (shutdown)
    }
    if (!op || !BRIDGE_TRANSITIONS[op.state].length) return;
    const { state } = op;
    if (err instanceof VaultLockedError) {
      this.wait(op, "Waiting: the vault is locked", 60_000);
      return;
    }
    const money = this.moneyLabel(op);
    // Before the burn nothing is at stake: a transaction that can't even be simulated, or that no longer verifies, ends the operation.
    if ((err instanceof SimulationFailed || err instanceof SourceRefusal) && (state === "APPROVED" || state === "SOURCE_SUBMITTED")) {
      if (!op.sourceTxs.some((t) => t.label === money && t.state !== "expired" && t.state !== "failed")) {
        this.move(op, [state], { state: "FAILED", error: `${err.message}. Nothing was ${this.past(op)}.` }, "error");
        return;
      }
    }
    const message = err instanceof BridgeError || err instanceof BridgeRefusal ? err.message : errorMessage(err);
    const attempts = op.attempts + 1;
    const inFlight = [...op.sourceTxs, ...op.destTxs].some((t) => t.state === "signed" || t.state === "submitted");
    const burned = op.sourceTxs.some((t) => t.label === money && t.state !== "expired" && t.state !== "failed");
    if (attempts >= ATTEMPTS_BEFORE_RECOVERY && !inFlight) {
      if (!burned && (state === "APPROVED" || state === "SOURCE_SUBMITTED")) {
        this.move(op, [state], { state: "FAILED", error: `Gave up after ${attempts} failed attempts: ${message}. Nothing was ${this.past(op)}.` }, "error");
        return;
      }
      if (state === "BRIDGE_PENDING" || state === "SOURCE_CONFIRMED" || state === "SOURCE_SUBMITTED" || state === "DESTINATION_EXECUTION") {
        this.recover(op, state, `Stopped after ${attempts} failed attempts: ${message}`);
        return;
      }
    }
    transitionBridgeOp(this.store, op.id, [state], { attempts, error: message, nextCheckAt: this.now() + backoffMs(ERROR_BASE_MS, attempts, ERROR_CAP_MS) });
  }
}
