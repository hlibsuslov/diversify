import { randomUUID } from "node:crypto";
import {
  CASH,
  LANE_RUNNABLE,
  laneCoinAddress,
  laneRoutes,
  planOwed,
  StableCoin,
  type BridgePlan,
  type ChainKey,
  type CrossChainSettings,
} from "@diversify/shared";
import { verifyRelayQuote } from "../chains/relay/checks.ts";
import type { RelayQuoteResult } from "../chains/relay/client.ts";
import { relayStable, type RelayChain, type RelayMove } from "../chains/relay/contracts.ts";
import { errorMessage } from "../chains/registry.ts";
import { hasLaneApproval, insertBridgeOp, laneBatchId, lanesHashOf, policyHashOf, transitionBridgeOp, type BridgeOpRow } from "../db/bridge-store.ts";
import type { CreditRow, Store, StrategyRow, WalletRow } from "../db/store.ts";
import { backoffMs } from "../lib/backoff.ts";
import type { Config } from "../config.ts";
import type { Vault } from "../vault/vault.ts";
import { isRelayChain, relayMoveOf } from "./bridge-relay.ts";
import { LANE_START_DEADLINE_MS } from "./bridge.ts";
import { setAsideDust } from "./dust.ts";
import type { EventBus } from "./events.ts";
import { releaseHeldDeposits } from "./lane-holds.ts";
import { fundingWaitsFor, fundingWaitsForPot, laneView, nextBuyReason, potReason, releaseStrandedReservations, strategyChains } from "./lanes.ts";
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
/** After the owner's "Not now" a strategy's next proposal waits this long. */
export const NOT_NOW_WAIT_MS = 6 * 3_600_000;
const CANCELLED_BY_OWNER = "Cancelled by the owner";

export interface LaneQuoter {
  quote(move: RelayMove): Promise<RelayQuoteResult>;
}

export interface LaneFunderDeps {
  store: Store;
  chains: { enabled(chain: ChainKey): boolean };
  vault: Pick<Vault, "unlocked">;
  bus: Pick<EventBus, "log" | "logThrottled">;
  config: Pick<Config, "allowLive">;
  relay: LaneQuoter;
  /** What a lane's pot is worth (the scheduler's own reading), to tell when a threshold lane needs money. */
  scheduler: Pick<BatchScheduler, "potUsd" | "depositUsd">;
  /** Called after a live transfer was made, to wake the stepper. */
  onStarted?: () => void;
  now?: () => number;
}

/** One lane's money of one kind: a destination lane, real or test. */
const laneKeyOf = (g: Pick<Group, "toChain" | "simulated">): string => `${g.toChain}|${g.simulated ? "paper" : "live"}`;

export type FunderOutcome =
  | { group: string; outcome: "started"; opId: string; paper: boolean }
  | { group: string; outcome: "proposed"; opId: string }
  | { group: string; outcome: "waiting" | "blocked"; reason: string };

interface Group {
  key: string;
  walletId: string;
  asset: string;
  toChain: ChainKey;
  simulated: boolean;
  credits: CreditRow[];
  amount: bigint;
}

/** What the owner's switches say right now, or why nothing may start. */
export function startBlocker(store: Store, config: Pick<Config, "allowLive">, vault: Pick<Vault, "unlocked">, paper: boolean): string | null {
  const s = store.getSettings();
  if (!s.crossChain.enabled) return "cross-chain execution is off";
  if (!s.crossChain.autoLanes) return "automatic lane transfers are off";
  if (s.killSwitch) return "the emergency stop is on";
  if (paper) return null;
  if (!(config.allowLive && s.tradingMode === "live")) return "live trading is off";
  if (!vault.unlocked) return "the vault is locked";
  return null;
}

export { policyHashOf };

class Refused extends Error {}

/**
 * Why `usd` more would break a cap over every live lane transfer of every strategy, or null. Paper ones count against nothing, and
 * neither does an open proposal (PLANNED, ADR 0005): it has moved nothing, and its approval checks the caps again
 * (lane-approval.ts), so one strategy's unanswered proposal never holds another's transfers.
 */
export function laneCapRefusal(store: Pick<Store, "db">, cc: CrossChainSettings, usd: number, nowMs: number): string | null {
  const sum = (sql: string, ...args: string[]) => Number((store.db.prepare(sql).get(...args) as { v: number }).v);
  const inTransit = sum(
    "SELECT COALESCE(SUM(usd_value), 0) v FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND state NOT IN ('PLANNED', 'DELIVERED', 'FAILED', 'SETTLED')",
  );
  if (inTransit + usd > cc.maxInTransitUsd + 1e-9)
    return `$${usd.toFixed(2)} on top of $${inTransit.toFixed(2)} in transit is over the $${cc.maxInTransitUsd} limit`;
  // A transfer counts on the day it was approved (by policy or by the owner), not the day it was proposed. One that never signed its
  // money transaction moved nothing and does not count against the day.
  const dayStart = `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const today = sum(
    "SELECT COALESCE(SUM(usd_value), 0) v FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND COALESCE(approved_at, created_at) >= ? AND state != 'PLANNED' AND NOT (state = 'FAILED' AND source_tx_hash IS NULL)",
    dayStart,
  );
  if (today + usd > cc.dailyTransferUsd + 1e-9)
    return `$${usd.toFixed(2)} on top of $${today.toFixed(2)} moved today is over the $${cc.dailyTransferUsd} daily limit`;
  return null;
}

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

/**
 * Why a strategy's live transfers wait for the owner, or null: a proposal of it is open, or the owner said "Not now" to the last one
 * less than 6 hours ago (the cancel of a proposal: a policy transfer never approved, cancelled by the owner).
 */
export function proposalHold(store: Store, strategyId: string, nowMs: number): string | null {
  const open = store.db
    .prepare("SELECT 1 FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND strategy_id = ? AND state = 'PLANNED' LIMIT 1")
    .get(strategyId);
  if (open) return "Waits for the owner's approval of its first transfer";
  const last = store.db
    .prepare(
      "SELECT updated_at FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND strategy_id = ? AND state = 'FAILED' AND approved_by IS NULL AND error LIKE ? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(strategyId, `${CANCELLED_BY_OWNER}%`) as { updated_at: string } | undefined;
  const again = last ? Date.parse(last.updated_at) + NOT_NOW_WAIT_MS : 0;
  return again > nowMs ? `The owner said not now: proposed again after ${new Date(again).toISOString().slice(11, 16)} UTC` : null;
}

/** A stablecoin amount in USD at face value, as every sum of the funder is read (the quote and its checks decide what moving it costs). */
function stableUsd(chain: ChainKey, asset: string, amount: bigint | string): number | null {
  const stable = isRelayChain(chain) ? relayStable(chain, asset) : null;
  return stable ? Number(amount) / 10 ** stable.decimals : null;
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
  /** The credits are test money (a simulated deposit): they are never mixed with real ones. */
  simulated: boolean;
  /** Made on paper: simulated deposit money, or paper trading. */
  paper: boolean;
  /** What Relay quoted (live and paper), or null on paper when only the route model was available. */
  quoted: { requestId: string; quotedOut: bigint; minimumOut: bigint; orderDeadline: number; receivedAtMs: number; raw: unknown } | null;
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
      const blocked = startBlocker(store, i.config, i.vault, i.paper);
      if (blocked) throw new Refused(blocked);
      const cc = store.getSettings().crossChain;
      // A strategy closed or paused while the quote was read is not funded: what it owes its lanes goes with its pot.
      const strategy = store.getStrategy(i.strategyId);
      if (!strategy || strategy.lifecycle !== "active") throw new Refused("the strategy is not active");
      if (!strategy.laneTransfers) throw new Refused("moves between chains are off for this strategy");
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
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running: Promise<unknown> | null = null;
  /** When a group may be tried again, and how many times in a row it didn't start. */
  private retry = new Map<string, { at: number; attempts: number; amount: bigint }>();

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
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      this.timer = setTimeout(() => void this.tick().finally(loop), intervalMs);
    };
    loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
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
    try {
      // Money owed to a chain a strategy no longer buys on (a refund that came back after its basket changed) is nobody's to move:
      // the lane it sits on spends it. Like held deposits, whatever the switches say. So is what a strategy with its moves between chains
      // off still owes (set aside by an older version, or given back by a withdrawal), a paused one's too (ADR 0011).
      for (const strategy of this.store.listStrategies()) {
        if (strategy.lifecycle !== "active" && (strategy.laneTransfers || strategy.lifecycle !== "paused")) continue;
        const freed = releaseStrandedReservations(this.store, strategy);
        if (freed > 0)
          this.deps.bus.log("info", "lanes.freed", `${strategy.name}: money set aside for another chain is spent where it is`, {
            strategyId: strategy.id,
            credits: freed,
          });
      }
    } catch (err) {
      this.deps.bus.logThrottled(
        "lanes.stranded",
        60_000,
        "warn",
        "lanes.funder",
        `Releasing money owed to a chain that left the basket failed: ${errorMessage(err)}`,
      );
    }
    const s = this.store.getSettings();
    if (!s.crossChain.enabled || !s.crossChain.autoLanes || s.killSwitch) return out;
    for (const strategy of this.store.listStrategies()) {
      if (strategy.lifecycle !== "active") continue;
      const lanes = this.store.lanesOf(strategy);
      if (lanes.length < 2) continue;
      try {
        await this.setAsideDust(strategy);
      } catch (err) {
        // Nothing of this strategy moves until the check can be made: a part of a dust deposit must never be bridged.
        this.deps.bus.logThrottled("lanes.dust", 60_000, "warn", "lanes.funder", `Setting aside dust deposits failed: ${errorMessage(err)}`, {
          strategyId: strategy.id,
        });
        continue;
      }
      const chains = strategyChains(this.store, strategy);
      const groups = this.groupsOf(strategy);
      let short: Map<string, number>;
      try {
        short = await this.potShortfalls(strategy, lanes, groups);
      } catch (err) {
        // A threshold lane's need can't be told: nothing of this strategy moves before it can.
        this.deps.bus.logThrottled("lanes.pot", 60_000, "warn", "lanes.funder", `Reading a lane's pot failed: ${errorMessage(err)}`, {
          strategyId: strategy.id,
        });
        continue;
      }
      for (const group of groups) {
        // Never pay to bring money to a chain with no tokens left (the credits are freed on the next pass).
        if (!chains.includes(group.toChain)) continue;
        try {
          out.push(await this.fund(strategy, lanes, group, short.get(laneKeyOf(group)) ?? null));
        } catch (err) {
          this.deps.bus.logThrottled(`lanes.fund:${group.key}`, 60_000, "warn", "lanes.funder", `Lane transfer failed to start: ${errorMessage(err)}`, {
            strategyId: strategy.id,
          });
          out.push(this.later(group, `An error: ${errorMessage(err)}`, "blocked"));
        }
      }
    }
    return out;
  }

  /**
   * A part owed to another lane of a deposit below the strategy's minDepositUsd is not moved: the whole deposit is set aside first
   * (engine/dust.ts), whether or not its own lane has seen it yet. It is valued as the lane values it (scheduler.depositUsd).
   */
  private async setAsideDust(s: StrategyRow): Promise<void> {
    if (s.minDepositUsd === null) return;
    const seen = new Set<string>();
    for (const c of this.store.openCredits(s.id)) {
      if (!c.reservedForLane || c.reservedForLane === CASH || !c.depositId || seen.has(c.depositId)) continue;
      seen.add(c.depositId);
      const d = this.store.getDeposit(c.depositId);
      if (d) setAsideDust(this.store, this.deps.bus, s, d.id, await this.deps.scheduler.depositUsd(d));
    }
  }

  /**
   * For each destination lane on a threshold schedule (real money and test money apart): the minimum batch its pot plus everything
   * owed to it, from every wallet and coin of the strategy, still falls short of. Read once before any transfer starts, so the groups
   * of one lane are judged on the same sum and move together.
   */
  private async potShortfalls(s: StrategyRow, lanes: { chain: ChainKey; walletId: string }[], groups: Group[]): Promise<Map<string, number>> {
    const owed = new Map<string, { toChain: ChainKey; simulated: boolean; usd: number }>();
    for (const g of groups) {
      const chain = this.store.getWallet(g.walletId)?.chain;
      const row = owed.get(laneKeyOf(g)) ?? { toChain: g.toChain, simulated: g.simulated, usd: 0 };
      row.usd += (chain ? stableUsd(chain, g.asset, g.amount) : null) ?? 0;
      owed.set(laneKeyOf(g), row);
    }
    const out = new Map<string, number>();
    for (const [key, o] of owed) {
      const lane = lanes.find((l) => l.chain === o.toChain);
      const view = lane ? laneView(s, lane) : null;
      if (view?.schedule.mode !== "threshold") continue;
      // No price for the pot counts as an empty one: money never moves earlier than it is known to be needed.
      const min = fundingWaitsForPot(view, (await this.deps.scheduler.potUsd(view, o.simulated)) ?? 0, o.usd);
      if (min !== null) out.set(key, min);
    }
    return out;
  }

  /** The credits owed to other lanes, per (source wallet, coin, destination lane, real or simulated): the money one transfer moves. */
  private groupsOf(s: StrategyRow): Group[] {
    const groups = new Map<string, Group>();
    for (const c of this.store.openCredits(s.id)) {
      // The stablecoin share stays on the wallet it landed on: it is nobody's debt.
      if (!c.reservedForLane || c.reservedForLane === CASH || c.reservedFor !== null) continue;
      const key = `${s.id}|${c.walletId}|${c.asset}|${c.reservedForLane}|${c.simulated ? "paper" : "live"}`;
      const g: Group = groups.get(key) ?? {
        key,
        walletId: c.walletId,
        asset: c.asset,
        toChain: c.reservedForLane,
        simulated: c.simulated,
        credits: [],
        amount: 0n,
      };
      g.credits.push(c);
      g.amount += BigInt(c.amount);
      groups.set(key, g);
    }
    return [...groups.values()];
  }

  /** A group that did not start: it is not asked again before `retry` says, and the first time it says why. */
  private later(g: Group, reason: string, outcome: "waiting" | "blocked", waitMs?: number): FunderOutcome {
    const attempts = (this.retry.get(g.key)?.attempts ?? 0) + 1;
    this.retry.set(g.key, { at: this.now() + (waitMs ?? backoffMs(RETRY_BASE_MS, attempts, RETRY_CAP_MS)), attempts, amount: g.amount });
    return { group: g.key, outcome, reason };
  }

  private async fund(s: StrategyRow, lanes: { chain: ChainKey; walletId: string }[], g: Group, potShortfall: number | null): Promise<FunderOutcome> {
    // A group that was refused is asked again later, or at once when more money joined it (a bigger sum costs a smaller share).
    const waiting = this.retry.get(g.key);
    if (waiting && waiting.at > this.now() && waiting.amount === g.amount) return { group: g.key, outcome: "waiting", reason: "Waiting before asking again" };

    const source = this.store.getWallet(g.walletId);
    const destLane = lanes.find((l) => l.chain === g.toChain);
    const dest = destLane ? this.store.getWallet(destLane.walletId) : null;
    if (!source || !dest || !lanes.some((l) => l.walletId === source.id))
      return this.later(g, "The strategy has no wallet on one of the two chains", "blocked");
    if (!source.enabled || !dest.enabled || !source.secret || source.keySource === "contract" || !dest.secret || dest.keySource === "contract")
      return this.later(g, "A lane wallet is disabled or can't sign", "blocked");
    if (!isRelayChain(source.chain) || !isRelayChain(dest.chain) || !this.deps.chains.enabled(source.chain) || !this.deps.chains.enabled(dest.chain))
      return this.later(g, "Relay doesn't move money between these chains here", "blocked");
    const stable = relayStable(source.chain, g.asset);
    const coin = StableCoin.options.find((c) => laneCoinAddress(source.chain, c) === g.asset);
    if (!stable || !coin) return this.later(g, "Only USDT and USDC move between chains", "blocked");

    const settings = this.store.getSettings();
    const cc = settings.crossChain;
    if (!s.laneTransfers) return { group: g.key, outcome: "blocked", reason: "Moves between chains are off for this strategy" };
    const paperMode = settings.tradingMode === "paper" || !this.deps.config.allowLive;
    // Paper moves only test money: what a real deposit owes a lane stays owed until live trading (ADR 0005).
    if (!g.simulated && paperMode) return { group: g.key, outcome: "blocked", reason: "live trading is off: real money owed to a lane moves only live" };
    const paper = g.simulated || paperMode;
    const blocked = startBlocker(this.store, this.deps.config, this.deps.vault, paper);
    if (blocked) return { group: g.key, outcome: "blocked", reason: blocked };
    // One proposal at a time per strategy, and none for 6 hours after the owner's "Not now"; nobody is asked for a quote meanwhile.
    const hold = paper ? null : proposalHold(this.store, s.id, this.now());
    if (hold) return { group: g.key, outcome: "waiting", reason: hold };

    // Money moves only when it is needed: a lane on a schedule can't spend it before its next buy, a threshold lane not before its pot
    // reaches the minimum batch, so it waits where it landed, grows with the next deposits, and travels in one transfer when it is
    // needed. A strategy that spends deposits as they come needs it now. Paper does the same: it rehearses what would happen. Nobody
    // is asked for a quote while it waits.
    const nextBuy = destLane ? fundingWaitsFor(this.store, laneView(s, destLane), this.now()) : null;
    if (nextBuy) return { group: g.key, outcome: "waiting", reason: nextBuyReason(nextBuy) };
    if (potShortfall !== null) return { group: g.key, outcome: "waiting", reason: potReason(potShortfall) };

    // The model decides only whether it is time to ask (is the sum above the smallest transfer the limit allows); the quote decides.
    const usd = Number(g.amount) / 10 ** stable.decimals;
    const routes = laneRoutes((chain) => this.deps.chains.enabled(chain), LANE_RUNNABLE);
    const plan = planOwed([{ from: { chain: source.chain, coin }, toChain: g.toChain, usd }], routes, cc.maxBridgeFeePct, undefined, true);
    const transfer = plan.transfers[0];
    // Below the smallest amount the limit allows nothing is asked of anyone: the next deposit changes the sum, and the next tick sees it.
    if (!transfer) return { group: g.key, outcome: "waiting", reason: plan.waits[0]?.reason ?? "No route this engine can run" };
    const destCoin = transfer.to.coin;
    const destAsset = laneCoinAddress(g.toChain, destCoin);
    const dst = destAsset ? relayStable(dest.chain as RelayChain, destAsset) : null;
    if (!destAsset || !dst) return this.later(g, "The destination coin is not one that moves", "blocked");

    const move = relayMoveOf({
      sourceChain: source.chain,
      destChain: dest.chain,
      sourceAsset: g.asset,
      destAsset,
      amount: g.amount,
      sourceAddress: source.address,
      destAddress: dest.address,
    });

    // Read right now, for exactly this sum. Deposits that land while it is read are other credits: they stay where they are.
    let quoted: StartLaneTransfer["quoted"] = null;
    let received: RelayQuoteResult | null = null;
    try {
      received = await this.deps.relay.quote(move);
    } catch (err) {
      if (!paper) return this.later(g, `Relay's quote failed: ${errorMessage(err)}`, "waiting");
      // On paper the route model stands in for a quote that couldn't be read.
    }
    if (received) {
      const verdict = await verifyRelayQuote(received.quote, { ...move, maxFeePct: cc.maxBridgeFeePct, now: Math.floor(this.now() / 1000) });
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
        return this.later(g, verdict.reason, "waiting", over ? OVER_LIMIT_WAIT_MS : undefined);
      }
      quoted = {
        requestId: verdict.requestId,
        quotedOut: verdict.quotedOut,
        minimumOut: verdict.minimumOut,
        orderDeadline: verdict.orderDeadline,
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
      simulated: g.simulated,
      paper,
      quoted,
      paperOut,
      config: this.deps.config,
      vault: this.deps.vault,
      nowMs: this.now(),
    });
    if (!result.ok) return this.later(g, result.reason, "waiting");

    this.retry.delete(g.key);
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
