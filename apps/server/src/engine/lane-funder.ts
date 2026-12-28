import { randomUUID } from "node:crypto";
import { CASH, CHAINS, laneCoinAddress, waitRecord, type BridgePlan, type ChainKey, type PegPrice } from "@diversify/shared";
import { verifyRelayQuote } from "../chains/relay/checks.ts";
import type { RelayQuoteResult } from "../chains/relay/client.ts";
import { relayStable, type RelayChain, type RelayMove } from "../chains/relay/contracts.ts";
import { errorMessage } from "../chains/registry.ts";
import { hasLaneApproval, insertBridgeOp, laneBatchId, lanesHashOf, policyHashOf, transitionBridgeOp, type BridgeOpRow } from "../db/bridge-store.ts";
import type { Store, StrategyRow, WalletRow } from "../db/store.ts";
import { backoffMs } from "../lib/backoff.ts";
import type { Config } from "../config.ts";
import type { Vault } from "../vault/vault.ts";
import { relayMoveOf } from "./bridge-relay.ts";
import { coinText } from "./coin-text.ts";
import { LANE_START_DEADLINE_MS } from "./bridge.ts";
import { setAsideDust } from "./dust.ts";
import type { EventBus } from "../db/events.ts";
import { Loop, loopFailed, type Pulse, Steps } from "./loop.ts";
import { netDebts, nettedText, pegsToRead } from "./lane-netting.ts";
import type { PriceService } from "./prices.ts";
import { gasUsdOf, hasMoveGas, laneBalance, originGas, signingRoom, type OriginGasDeps } from "./lane-gas.ts";
import { releaseHeldDeposits } from "./lane-holds.ts";
import { owePots } from "./deposit-chains.ts";
import { buyingChains, endMoves, releaseStrandedReservations } from "./lanes.ts";
import {
  attemptsOf,
  gateOf,
  laneCapWait,
  lastOutcome,
  owedGroups,
  potShortfalls,
  proposalHold,
  pruneOutcomes,
  saveOutcome,
  shortfallOf,
  startBlock,
  type Group,
  type PotNeed,
  type WaitNote,
} from "./lane-waits.ts";
import type { BatchScheduler } from "./scheduler.ts";

/**
 * The lane funder (docs/CHAIN_LANES.md, phase 4): the loop that moves money a deposit owes to another chain of the same strategy.
 *
 * A deposit that landed on one lane's wallet was split by the basket's weights: the share of every other lane is a credit on that
 * wallet reserved for that lane. Per (strategy, wallet, coin, destination lane) the funder sums those credits and asks the route
 * model whether moving them costs at most the owner's limit; below that it waits (and the next deposits grow the sum). Above, it
 * asks Relay for a quote of exactly that sum, verifies the quote field by field, and, only if the quote costs at most the limit too,
 * makes the transfer: the credits are consumed, the operation is inserted and approved by policy in ONE database transaction, so a
 * credit is spent once and a restart finds either the whole transfer or nothing. The bridge stepper then carries it out.
 *
 * Nothing here signs. What may start: `crossChain.enabled` and the owner-only `autoLanes`, live trading, the emergency stop off and
 * an unlocked vault, all read again inside the transaction; the caps `maxInTransitUsd` and `dailyTransferUsd` are summed in SQL in it.
 * On paper (credits of a simulated deposit) the same transaction records the transfer as already delivered, and credits the
 * simulated arrival at the quoted output: no balance is touched and no cap is used. What a real deposit owes another lane never moves
 * on paper: it waits, owed, for live trading (ADR 0005).
 *
 * The owner's approval (ADR 0005): a live transfer starts by policy only when the owner approved the strategy's set of lanes under
 * the current policy. Without that, the same transaction stores it as a proposal (PLANNED, its credits consumed, the verified quote in
 * its plan) and nothing else of the strategy starts until the owner approves it or says "Not now".
 */

const TICK_MS = 30_000;
const RETRY_BASE_MS = 60_000;
const RETRY_CAP_MS = 30 * 60_000;
/** A quote over the owner's limit is read again after this long: prices and fees move, nothing is raised. */
const OVER_LIMIT_WAIT_MS = 10 * 60_000;
const SLIPPAGE_BPS_MAX_WAIT_SEC = 3_600;
export interface LaneQuoter {
  quote(move: RelayMove): Promise<RelayQuoteResult>;
}

export interface LaneFunderDeps {
  store: Store;
  chains: { enabled(chain: ChainKey): boolean } & OriginGasDeps["chains"];
  /** `pegPrice`: what USDT and USDC trade at; without it only the same coin is netted. */
  prices: OriginGasDeps["prices"] & Partial<Pick<PriceService, "pegPrice">>;
  vault: Pick<Vault, "unlocked">;
  bus: Pick<EventBus, "log" | "logThrottled">;
  config: Pick<Config, "allowLive">;
  relay: LaneQuoter;
  /** What a lane's pot is worth (the scheduler's own reading), to tell when a threshold lane needs money. */
  scheduler: Pick<BatchScheduler, "potUsd" | "depositUsd" | "shortOnArrival">;
  /** Called after a live transfer was made, to wake the stepper. */
  onStarted?: () => void;
  now?: () => number;
}

export type FunderOutcome =
  | { group: string; outcome: "started"; opId: string; paper: boolean }
  | { group: string; outcome: "proposed"; opId: string }
  | { group: string; outcome: "waiting" | "blocked"; reason: string };

export { policyHashOf };

class Refused extends Error {}

/** Why `usd` more would break one of the owner's transfer limits, in words, or null (laneCapWait has the figures). */
export const laneCapRefusal = (...args: Parameters<typeof laneCapWait>): string | null => laneCapWait(...args)?.reason ?? null;

/** An open proposal the owner hasn't answered in this long ends: its quote is long stale, and its money is owed again. */
export const PROPOSAL_MAX_AGE_MS = 24 * 3_600_000;

/** Ends the live lane proposals older than PROPOSAL_MAX_AGE_MS (nothing was signed for them); the next round proposes afresh. */
export function expireProposals(store: Store, bus: Pick<EventBus, "log">, nowMs: number): number {
  const cutoff = new Date(nowMs - PROPOSAL_MAX_AGE_MS).toISOString();
  const old = store.db
    .prepare("SELECT id, strategy_id FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND state = 'PLANNED' AND created_at <= ?")
    .all(cutoff) as { id: string; strategy_id: string }[];
  let ended = 0;
  for (const p of old) {
    const failed = transitionBridgeOp(store, p.id, ["PLANNED"], {
      state: "FAILED",
      error: "No answer from the owner in 24 h; nothing was sent. A new proposal follows with a fresh quote",
      note: null,
    });
    if (!failed) continue;
    ended++;
    bus.log("warn", "lanes.proposal_expired", `Lane proposal ${p.id} ended unanswered after 24 h: its money is owed again`, {
      operationId: p.id,
      strategyId: p.strategy_id,
      reason: "unanswered",
    });
  }
  return ended;
}

export interface StartLaneTransfer {
  strategyId: string;
  source: WalletRow;
  dest: WalletRow;
  sourceAsset: string;
  destAsset: string;
  /** The credits the transfer consumes, all open, of this strategy, on the source wallet, in this coin, owed to the destination lane. */
  creditIds: string[];
  amount: bigint;
  usd: number;
  /** The smallest deposit that counts, as it was when these credits were checked against it. */
  minDepositUsd: number | null;
  /** The credits are test money (a simulated deposit): they are never mixed with real ones. */
  simulated: boolean;
  /** Made on paper: simulated deposit money, or paper trading. */
  paper: boolean;
  /** What Relay quoted (live and paper), or null on paper when only the route model was available. */
  quoted: {
    requestId: string;
    quotedOut: bigint;
    minimumOut: bigint;
    orderDeadline: number;
    networkFeeUsd: number;
    costUsd: number;
    costPct: number;
    receivedAtMs: number;
    raw: unknown;
  } | null;
  /** The simulated output, destination base units (paper). */
  paperOut: bigint;
  config: Pick<Config, "allowLive">;
  vault: Pick<Vault, "unlocked">;
  nowMs: number;
}

export type StartResult = { ok: true; op: BridgeOpRow; proposal: boolean } | { ok: false; reason: string };

/**
 * Makes one lane transfer: the gates and caps are read, the credits consumed and the operation inserted and approved, all in one
 * transaction. A refusal changes nothing.
 */
export function startLaneTransfer(store: Store, i: StartLaneTransfer): StartResult {
  try {
    return store.transaction(() => {
      const blocked = startBlock(store, i.config, i.vault, i.paper);
      if (blocked) throw new Refused(blocked.reason);
      const cc = store.getSettings().crossChain;
      // A strategy closed or paused while the quote was read is not funded: what it owes its lanes goes with its pot.
      const strategy = store.getStrategy(i.strategyId);
      if (!strategy || strategy.lifecycle !== "active") throw new Refused("the strategy is not active");
      if (!strategy.laneTransfers) throw new Refused("moves between chains are off for this strategy");
      // Disabled while the quote was read: started, the transfer would only wait unsigned until its deadline.
      if (!store.getWallet(i.source.id)?.enabled || !store.getWallet(i.dest.id)?.enabled) throw new Refused("A lane wallet is disabled or can't sign");
      if (strategy.minDepositUsd !== i.minDepositUsd) throw new Refused("the smallest deposit that counts was changed: the deposits are checked again");
      // Paper moves only test money: what a real deposit owes a lane waits for live trading (ADR 0005).
      if (i.paper && !i.simulated) throw new Refused("live trading is off");
      const lanesHash = lanesHashOf(store.lanesOf(strategy).map((l) => l.chain));
      const policyHash = policyHashOf(cc, i.paper ? "paper" : "live");
      // A live transfer starts by policy only after the owner's approval of these lanes under this policy; else it is a proposal.
      const proposal = !i.paper && !hasLaneApproval(store, i.strategyId, lanesHash, policyHash);
      if (proposal && proposalHold(store, i.strategyId, i.nowMs)) throw new Refused("A proposal of this strategy waits for the owner");

      if (!i.paper) {
        const over = laneCapRefusal(store, cc, i.usd, i.nowMs);
        if (over) throw new Refused(over);
      }

      // The credits are what was quoted: open, this strategy's, on this wallet and coin, owed to this lane, and adding up to the amount.
      const ids = i.creditIds;
      const rows = store.db
        .prepare(
          `SELECT id, strategy_id, wallet_id, asset, amount, reserved_for_lane, reserved_for, simulated FROM credits WHERE batch_id IS NULL AND id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(...ids) as {
        id: string;
        strategy_id: string;
        wallet_id: string;
        asset: string;
        amount: string;
        reserved_for_lane: string | null;
        reserved_for: string | null;
        simulated: number;
      }[];
      const sum = rows.reduce((total, r) => total + BigInt(r.amount), 0n);
      const same = rows.every(
        (r) =>
          r.strategy_id === i.strategyId &&
          r.wallet_id === i.source.id &&
          r.asset === i.sourceAsset &&
          r.reserved_for_lane === i.dest.chain &&
          r.reserved_for === null &&
          Boolean(r.simulated) === i.simulated,
      );
      if (rows.length !== ids.length || !same || sum !== i.amount) throw new Refused("The credits changed while the transfer was made");

      const id = randomUUID();
      const consumed = store.consumeCredits(ids, laneBatchId(id));
      if (consumed !== ids.length) throw new Refused("A credit was spent while the transfer was made");

      const srcDec = relayStable(i.source.chain as RelayChain, i.sourceAsset)?.decimals ?? 6;
      const dstDec = relayStable(i.dest.chain as RelayChain, i.destAsset)?.decimals ?? 6;
      const minOut = i.quoted?.minimumOut ?? i.paperOut;
      const minOutInSource = dstDec >= srcDec ? minOut / 10n ** BigInt(dstDec - srcDec) : minOut * 10n ** BigInt(srcDec - dstDec);
      const plan: BridgePlan = {
        adapter: "relay",
        speed: "standard",
        minFinalityThreshold: 0,
        // Neutral CCTP fields, so everything that reads a bridge plan still parses: the most the transfer may cost, the least it pays.
        maxFee: (i.amount > minOutInSource ? i.amount - minOutInSource : 0n).toString(),
        minReceive: minOut.toString(),
        buy: null,
        maxWaitSec: SLIPPAGE_BPS_MAX_WAIT_SEC,
        lane: {
          provider: "relay",
          strategyId: i.strategyId,
          policyHash,
          lanesHash,
          quote: {
            requestId: i.quoted?.requestId ?? `paper:${id}`,
            outAmount: (i.quoted?.quotedOut ?? i.paperOut).toString(),
            minOut: minOut.toString(),
            expiresAt: i.quoted?.orderDeadline ?? Math.floor(i.nowMs / 1000),
            quotedAt: i.quoted?.receivedAtMs ?? i.nowMs,
            raw: i.quoted?.raw ?? null,
            ...(i.quoted ? { networkFeeUsd: i.quoted.networkFeeUsd, costUsd: i.quoted.costUsd, costPct: i.quoted.costPct } : {}),
          },
        },
      };
      const op = insertBridgeOp(store, {
        id,
        state: i.paper ? "DELIVERED" : "PLANNED",
        kind: "lane",
        strategyId: i.strategyId,
        provider: "relay",
        policyHash,
        usdValue: i.usd,
        mode: i.paper ? "paper" : "live",
        adapter: "relay",
        sourceChain: i.source.chain,
        destChain: i.dest.chain,
        sourceWalletId: i.source.id,
        destWalletId: i.dest.id,
        recipient: i.dest.address,
        sourceAsset: i.sourceAsset,
        destAsset: i.destAsset,
        amount: i.amount.toString(),
        plan,
        createdBy: "policy",
        // The daily cap above reads its day from this clock: the row is dated by the same one.
        createdAt: new Date(i.nowMs).toISOString(),
      });
      const approvedAt = new Date(i.nowMs).toISOString();
      if (i.paper) {
        const paid = i.paperOut;
        const done = transitionBridgeOp(store, id, ["DELIVERED"], {
          approvedBy: "policy",
          approvedAt,
          receivedAmount: paid.toString(),
          note: "Made on paper: nothing was signed or sent",
        });
        // The simulated arrival: money of the destination lane that only exists on paper, spent there as a paper trade.
        store.addCredit({
          strategyId: i.strategyId,
          walletId: i.dest.id,
          depositId: null,
          asset: i.destAsset,
          amount: paid.toString(),
          simulated: true,
          transferredFrom: id,
          note: `lane:${id}`,
        });
        return { ok: true as const, op: done ?? op, proposal: false };
      }
      if (proposal) {
        const proposed = transitionBridgeOp(store, id, ["PLANNED"], { note: "Waits for the owner's approval" });
        return { ok: true as const, op: proposed ?? op, proposal: true };
      }
      const approved = transitionBridgeOp(store, id, ["PLANNED"], {
        state: "APPROVED",
        approvedBy: "policy",
        approvedAt,
        deadlineAt: new Date(i.nowMs + LANE_START_DEADLINE_MS).toISOString(),
        note: "Approved by policy: waiting to start",
        nextCheckAt: 0,
      });
      if (!approved) throw new Refused("The transfer could not be approved");
      return { ok: true as const, op: approved, proposal: false };
    });
  } catch (err) {
    if (err instanceof Refused) return { ok: false, reason: err.message };
    throw err;
  }
}

export class LaneFunder {
  private deps: LaneFunderDeps;
  private loop: Loop | null = null;
  private readonly steps = new Steps();
  private running: Promise<unknown> | null = null;

  constructor(deps: LaneFunderDeps) {
    this.deps = deps;
  }

  private get store(): Store {
    return this.deps.store;
  }
  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  start(intervalMs = TICK_MS): void {
    this.loop = new Loop({ every: intervalMs, run: () => this.tick(), onError: loopFailed(this.deps.bus, "lane_funder") });
    this.loop.start();
  }

  stop(): void {
    this.loop?.stop();
  }

  /** Its last finished round and its oldest open step, epoch ms. */
  pulse(): Pulse {
    return { lastTickAt: this.loop?.endedAt || null, openSince: this.steps.oldest() };
  }

  /**
   * What one lane owes another is looked at now: a deposit was split between lanes, a transfer arrived (deposits held for it are
   * released) or was refunded (its money is owed again), its transaction is proven never to have landed, or the owner answered a
   * proposal. A pass wakes nothing by itself, and a lane that fails or is refunded twice in a row pauses (lane-waits.ts), so a wake
   * can't start transfers in a circle. A transfer that failed any other way waits for the next tick.
   */
  wake(): void {
    this.loop?.wake();
  }

  async drain(timeoutMs: number): Promise<void> {
    await Promise.race([this.running?.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }

  /** One pass over every strategy with lanes. Public for tests. */
  async tick(): Promise<FunderOutcome[]> {
    if (this.running) return [];
    const run = this.run();
    this.running = run;
    try {
      return await run;
    } finally {
      this.running = null;
    }
  }

  private async run(): Promise<FunderOutcome[]> {
    const out: FunderOutcome[] = [];
    try {
      // A proposal unanswered for 24 h ends first, so this round can propose afresh (ADR 0005).
      expireProposals(this.store, this.deps.bus, this.now());
    } catch (err) {
      this.deps.bus.logThrottled("lanes.expire", 60_000, "warn", "lanes.funder", `Ending stale proposals failed: ${errorMessage(err)}`);
    }
    try {
      // Money held while a transfer was under way and has none now is released first, whatever the switches say.
      releaseHeldDeposits(this.store);
    } catch (err) {
      this.deps.bus.logThrottled("lanes.release", 60_000, "warn", "lanes.funder", `Releasing held deposits failed: ${errorMessage(err)}`);
    }
    // Money owed to a chain a strategy no longer buys on (a refund that came back after its basket changed) is nobody's to move:
    // the lane it sits on spends it. Like held deposits, whatever the switches say. So is what a strategy with its moves between chains
    // off still owes (set aside by an older version, or given back by a withdrawal), a paused one's too (ADR 0011). Each strategy by
    // itself: one whose books can't be freed doesn't keep the others' money set aside.
    for (const strategy of this.store.listStrategies()) {
      if (strategy.lifecycle !== "active" && (strategy.laneTransfers || strategy.lifecycle !== "paused")) continue;
      try {
        const freed = strategy.laneTransfers ? releaseStrandedReservations(this.store, strategy) : endMoves(this.store, strategy.id);
        if (freed > 0)
          this.deps.bus.log("info", "lanes.freed", `${strategy.name}: money set aside for another chain is spent where it is`, {
            strategyId: strategy.id,
            credits: freed,
          });
        const owed = strategy.lifecycle === "active" ? owePots(this.store, strategy) : 0;
        if (owed > 0)
          this.deps.bus.log("info", "lanes.owed", `${strategy.name}: money on a chain it only takes deposits on is set aside for the chains it buys on`, {
            strategyId: strategy.id,
            credits: owed,
          });
      } catch (err) {
        this.deps.bus.logThrottled(
          `lanes.stranded:${strategy.id}`,
          60_000,
          "warn",
          "lanes.funder",
          `Releasing money owed to a chain that left the basket failed: ${errorMessage(err)}`,
        );
      }
    }
    for (const { id } of this.store.listStrategies()) await this.steps.take(id, () => this.fundStrategy(id, out));
    return out;
  }

  private async fundStrategy(id: string, out: FunderOutcome[]): Promise<void> {
    let settled: { strategy: StrategyRow; groups: Group[] } | null;
    try {
      settled = await this.settleBooks(id);
    } catch (err) {
      // Nothing of this strategy moves this round: a part of a dust deposit must never be bridged.
      this.deps.bus.logThrottled("lanes.dust", 60_000, "warn", "lanes.funder", `Settling what lanes owe each other failed: ${errorMessage(err)}`, {
        strategyId: id,
      });
      return;
    }
    const cc = this.store.getSettings().crossChain;
    if (!settled || !cc.enabled || !cc.autoLanes) return;
    const { strategy, groups } = settled;
    const lanes = this.store.lanesOf(strategy);
    const chains = buyingChains(this.store, strategy);
    let short: Map<string, PotNeed>;
    try {
      short = await potShortfalls(this.deps, strategy, lanes, groups);
    } catch (err) {
      // A threshold lane's need can't be told: nothing of this strategy moves before it can.
      this.deps.bus.logThrottled("lanes.pot", 60_000, "warn", "lanes.funder", `Reading a lane's pot failed: ${errorMessage(err)}`, {
        strategyId: strategy.id,
      });
      return;
    }
    for (const group of groups) {
      // Never pay to bring money to a chain with no tokens left (the credits are freed on the next pass).
      if (!chains.includes(group.toChain)) continue;
      try {
        out.push(await this.fund(strategy, lanes, group, shortfallOf(short, group)));
      } catch (err) {
        this.deps.bus.logThrottled(`lanes.fund:${group.key}`, 60_000, "warn", "lanes.funder", `Lane transfer failed to start: ${errorMessage(err)}`, {
          strategyId: strategy.id,
        });
        out.push(this.later(strategy, group, { reason: `An error: ${errorMessage(err)}`, wait: waitRecord("other") }, "blocked"));
      }
    }
    pruneOutcomes(this.store, strategy.id);
  }

  /**
   * Before anything is quoted, and in the books only, so the switches for moves don't matter (the emergency stop does: freed money is
   * spent): deposits too small to count are set aside, and what two lanes owe each other is given back to each. Returns the strategy
   * and what it still owes, read in the same instant; null when there is nothing to do for it.
   *
   * Valuing deposits waits for prices, and a deposit or an edit may come in meanwhile. So values are read first, and the books are only
   * touched once every deposit owed to a lane has one: a part of a dust deposit must be neither netted nor bridged. A deposit is valued
   * as its own lane values it (scheduler.depositUsd).
   */
  private async settleBooks(id: string): Promise<{ strategy: StrategyRow; groups: Group[] } | null> {
    const values = new Map<string, number | null>();
    const pegs = new Map<string, PegPrice | null>();
    for (;;) {
      const s = this.store.getStrategy(id);
      if (!s || s.lifecycle !== "active" || this.store.lanesOf(s).length < 2 || this.store.getSettings().killSwitch) return null;
      const owed =
        s.minDepositUsd === null
          ? []
          : [...new Set(this.store.openCredits(s.id).flatMap((c) => (c.reservedForLane && c.reservedForLane !== CASH && c.depositId ? [c.depositId] : [])))];
      const unread = owed.filter((d) => !values.has(d));
      if (unread.length > 0) {
        for (const d of unread) {
          const deposit = this.store.getDeposit(d);
          values.set(d, deposit ? await this.deps.scheduler.depositUsd(deposit) : null);
        }
        continue;
      }
      if (await this.readPegs(s, pegs)) continue;
      for (const d of owed) setAsideDust(this.store, this.deps.bus, s, d, values.get(d) ?? null);
      const netted = netDebts(this.store, s, (chain, asset) => pegs.get(`${chain}:${asset}`) ?? null, this.now());
      for (const n of netted) this.deps.bus.log("info", "lanes.netted", nettedText(s.name, n), { strategyId: s.id, ...n });
      return { strategy: s, groups: owedGroups(this.store, s) };
    }
  }

  /**
   * USDT cancels USDC only while both hold their peg (ADR 0028): the prices of the coins that could are read like the deposits'
   * values, before the books are touched. Returns whether it waited for any, so the books are read again. A price that can't be
   * read stays unknown for this round, and unknown nets nothing.
   */
  private async readPegs(s: StrategyRow, pegs: Map<string, PegPrice | null>): Promise<boolean> {
    const coins = s.laneTransfers ? pegsToRead(this.store, s).filter((c) => !pegs.has(`${c.chain}:${c.asset}`)) : [];
    for (const c of coins) {
      const read = this.deps.prices.pegPrice?.(c.chain, c.asset);
      pegs.set(`${c.chain}:${c.asset}`, read ? await read.catch(() => null) : null);
    }
    return coins.length > 0;
  }

  /** A group whose attempt came to nothing: why is stored, and it is not asked again before `waitMs` (or a growing pause) has passed. */
  private later(s: StrategyRow, g: Group, note: WaitNote, outcome: "waiting" | "blocked", waitMs?: number): FunderOutcome {
    const attempts = attemptsOf(this.store, s.id, g) + 1;
    const retryAt = this.now() + (waitMs ?? backoffMs(RETRY_BASE_MS, attempts, RETRY_CAP_MS));
    const wait = { ...note.wait, at: new Date(retryAt).toISOString() };
    saveOutcome(this.store, s.id, g, { reason: note.reason, wait }, attempts, retryAt);
    return { group: g.key, outcome, reason: note.reason };
  }

  private async fund(s: StrategyRow, lanes: { chain: ChainKey; walletId: string }[], g: Group, short: PotNeed | null): Promise<FunderOutcome> {
    const gate = gateOf(this.deps, s, lanes, g, short, this.now());
    if (!gate.open) return { group: g.key, outcome: gate.blocked ? "blocked" : "waiting", reason: gate.note.reason };
    // A group that was refused is asked again later, or at once when more money joined it (a bigger sum costs a smaller share) or the
    // owner changed a limit.
    const last = lastOutcome(this.store, s.id, g);
    if (last && last.retryAt > this.now()) return { group: g.key, outcome: "waiting", reason: last.reason };

    const { source, dest, coin, usd, paper, transfer } = gate;
    const cc = this.store.getSettings().crossChain;
    const destCoin = transfer.to.coin;
    const destAsset = laneCoinAddress(g.toChain, destCoin);
    const dst = destAsset ? relayStable(dest.chain as RelayChain, destAsset) : null;
    if (!destAsset || !dst)
      return this.later(s, g, { reason: "The destination coin is not one that moves", wait: waitRecord("noRoute", { haveUsd: usd }) }, "blocked");

    const move = relayMoveOf({
      sourceChain: source.chain,
      destChain: dest.chain,
      sourceAsset: g.asset,
      destAsset,
      amount: g.amount,
      sourceAddress: source.address,
      destAddress: dest.address,
    });

    // What the owner's limit counts beside the quote. Not known: nobody is asked, the money waits and it is read again.
    const gas = await originGas(this.deps, source.chain, g.asset);
    if (gas === null) {
      const reason = `The network fee on ${CHAINS[source.chain].name} can't be read, so what moving it costs is unknown`;
      return this.later(s, g, { reason, wait: waitRecord("provider", { haveUsd: usd }) }, "waiting");
    }

    // What the stepper would wait for until the transfer's start deadline: without it the transfer ends, its money is owed again and the
    // next round starts the same one, without end.
    if (!paper) {
      const driver = this.deps.chains.get(source.chain);
      if (!(await hasMoveGas(driver, source.address))) {
        const reason = `Waiting for ${CHAINS[source.chain].nativeSymbol} on the source wallet to pay network fees`;
        return this.later(s, g, { reason, wait: waitRecord("other", { haveUsd: usd }) }, "blocked");
      }
      const held = await laneBalance(this.store, driver, source, g.asset, null);
      if (held < g.amount) {
        const amount = (n: bigint) => coinText(this.store, source.chain, g.asset, n);
        const reason = `Waiting: only ${amount(held > 0n ? held : 0n)} of ${amount(g.amount)} are free on the source wallet`;
        return this.later(s, g, { reason, wait: waitRecord("other", { haveUsd: usd }) }, "blocked");
      }
    }

    // Read right now, for exactly this sum. Deposits that land while it is read are other credits: they stay where they are.
    let quoted: StartLaneTransfer["quoted"] = null;
    let received: RelayQuoteResult | null = null;
    try {
      received = await this.deps.relay.quote(move);
    } catch (err) {
      if (!paper) return this.later(s, g, { reason: `Relay's quote failed: ${errorMessage(err)}`, wait: waitRecord("provider", { haveUsd: usd }) }, "waiting");
      // On paper the route model stands in for a quote that couldn't be read.
    }
    if (received) {
      const gasUsd = gasUsdOf(gas, received.quote);
      const verdict = await verifyRelayQuote(received.quote, {
        ...move,
        maxFeePct: cc.maxBridgeFeePct,
        ownGasUsd: gasUsd,
        coinUsd: gas.coinUsd,
        now: Math.floor(this.now() / 1000),
      });
      if (!verdict.ok) {
        const over = verdict.code === "fee_over_limit" || verdict.code === "slippage_over_limit";
        this.deps.bus.logThrottled(
          `lanes.refused:${g.key}`,
          10 * 60_000,
          over ? "info" : "warn",
          "lanes.funder",
          `Relay's quote was not used: ${verdict.reason}`,
          {
            strategyId: s.id,
            code: verdict.code,
          },
        );
        const figures = { haveUsd: usd, costUsd: verdict.costUsd ?? null, costPct: verdict.costPct ?? null, limitPct: cc.maxBridgeFeePct };
        const wait = over ? waitRecord("fee", figures) : waitRecord("provider", { haveUsd: usd });
        return this.later(s, g, { reason: verdict.reason, wait }, "waiting", over ? OVER_LIMIT_WAIT_MS : undefined);
      }
      // It fits, but nothing would be signed: not started, or it would only wait for its quote to grow old, over and over.
      if (move.originChain !== "solana" && verdict.networkFeeRoomUsd < gasUsd * signingRoom(source.chain)) {
        const figures = { haveUsd: usd, costUsd: verdict.costUsd, costPct: verdict.costPct, limitPct: cc.maxBridgeFeePct };
        const reason = "The network fee is too close to the bridge fee limit (Settings › Cross-chain) to be signed safely";
        return this.later(s, g, { reason, wait: waitRecord("fee", figures) }, "waiting", OVER_LIMIT_WAIT_MS);
      }
      quoted = {
        requestId: verdict.requestId,
        quotedOut: verdict.quotedOut,
        minimumOut: verdict.minimumOut,
        orderDeadline: verdict.orderDeadline,
        networkFeeUsd: verdict.networkFeeUsd,
        costUsd: verdict.costUsd,
        costPct: verdict.costPct,
        receivedAtMs: received.receivedAtMs,
        raw: received.quote,
      };
    }
    const paperOut = quoted?.quotedOut ?? modelOutput(usd, transfer.costUsd, dst.decimals);

    const result = startLaneTransfer(this.store, {
      strategyId: s.id,
      source,
      dest,
      sourceAsset: g.asset,
      destAsset,
      creditIds: g.credits.map((c) => c.id),
      amount: g.amount,
      usd,
      minDepositUsd: s.minDepositUsd,
      simulated: g.simulated,
      paper,
      quoted,
      paperOut,
      config: this.deps.config,
      vault: this.deps.vault,
      nowMs: this.now(),
    });
    // What refused it inside the transaction is read again by the gate on the next round, with its own code.
    if (!result.ok) return this.later(s, g, { reason: result.reason, wait: waitRecord("other", { haveUsd: usd }) }, "waiting");

    if (result.proposal) {
      this.deps.bus.log(
        "warn",
        "lanes.proposal",
        `Lane transfer waits for the owner's approval: $${usd.toFixed(2)} ${coin} ${source.chain} → ${dest.chain} (${destCoin})`,
        { operationId: result.op.id, strategyId: s.id, usd, from: source.chain, to: dest.chain },
      );
      return { group: g.key, outcome: "proposed", opId: result.op.id };
    }
    this.deps.bus.log(
      "warn",
      "lanes.transfer",
      `Lane transfer ${paper ? "made on paper" : "started"}: $${usd.toFixed(2)} ${coin} ${source.chain} → ${dest.chain} (${destCoin})`,
      { operationId: result.op.id, strategyId: s.id, paper },
    );
    if (!paper) this.deps.onStarted?.();
    return { group: g.key, outcome: "started", opId: result.op.id, paper };
  }
}

/** The simulated arrival when no quote could be read on paper: the amount less what the route model says moving it costs, in destination base units. */
function modelOutput(usd: number, costUsd: number, destDecimals: number): bigint {
  const micro = BigInt(Math.max(0, Math.floor((usd - costUsd) * 1e6)));
  return destDecimals >= 6 ? micro * 10n ** BigInt(destDecimals - 6) : micro / 10n ** BigInt(6 - destDecimals);
}
