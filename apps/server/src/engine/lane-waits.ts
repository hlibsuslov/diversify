import {
  CASH,
  CHAINS,
  LANE_SWITCH_WAIT,
  laneCoinAddress,
  laneSwitchOff,
  movableOwed,
  planOwed,
  StableCoin,
  waitRecord,
  type ChainKey,
  type CrossChainSettings,
  type LaneCapUsage,
  type LaneOwed,
  type LaneSwitch,
  type LaneTransfer,
  type WaitRecord,
} from "@diversify/shared";
import type { Config } from "../config.ts";
import { relayStable } from "../chains/relay/contracts.ts";
import { failedMovesInARow, nonceHolder, policyHashOf } from "../db/bridge-store.ts";
import type { CreditRow, Store, StrategyRow, WalletRow } from "../db/store.ts";
import { backoffMs } from "../lib/backoff.ts";
import type { Vault } from "../vault/vault.ts";
import { isRelayChain } from "./bridge-relay.ts";
import { laneRoutesHeld, laneRoutesNow } from "./lane-route-gas.ts";
import { fundingWaitsFor, fundingWaitsForPot, laneView, nextBuyReason, potReason } from "./lanes.ts";
import type { BatchScheduler } from "./scheduler.ts";

/**
 * Why money owed to another lane waits, told once for everyone: the lane funder decides by it, the panel, the API and agent tools show
 * it. What can be read again (switches, caps, the schedule, the sum) is never stored, so it can't go stale; only what an attempt
 * found out (a quote over the limit, a provider that didn't answer) is, per group, and it stops counting once the sum or the policy
 * it was found under has changed.
 */

export interface WaitNote {
  reason: string;
  wait: WaitRecord;
  /** The figures are one token's share, not the pot's: what the pot is short of can't be told from them. */
  oneToken?: true;
}

/** One group of owed credits: the money one transfer moves. */
export interface Group {
  key: string;
  walletId: string;
  asset: string;
  toChain: ChainKey;
  simulated: boolean;
  credits: CreditRow[];
  amount: bigint;
}

type LaneRef = { chain: ChainKey; walletId: string };

export interface GateDeps {
  store: Store;
  chains: { enabled(chain: ChainKey): boolean; down?(chain: ChainKey, nowMs: number): string | null };
  config: Pick<Config, "allowLive">;
  vault: Pick<Vault, "unlocked">;
}

/** After the owner's "Not now" a strategy's next proposal waits this long. */
export const NOT_NOW_WAIT_MS = 6 * 3_600_000;
const CANCELLED_BY_OWNER = "Cancelled by the owner";

/** The credits owed to other lanes, per (source wallet, coin, destination lane, real or simulated): the money one transfer moves. */
export function owedGroups(store: Store, s: Pick<StrategyRow, "id">): Group[] {
  const groups = new Map<string, Group>();
  for (const c of store.openCredits(s.id)) {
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

/** A stablecoin amount in USD at face value, as every sum of the funder is read (the quote and its checks decide what moving it costs). */
function stableUsd(chain: ChainKey, asset: string, amount: bigint | string): number | null {
  const stable = isRelayChain(chain) ? relayStable(chain, asset) : null;
  return stable ? Number(amount) / 10 ** stable.decimals : null;
}

/** One lane's money of one kind: a destination lane, real or test. */
const laneKeyOf = (g: Pick<Group, "toChain" | "simulated">): string => `${g.toChain}|${g.simulated ? "paper" : "live"}`;

export interface PotNeed {
  minUsd: number;
  haveUsd: number;
  oneToken?: true;
}

/**
 * For each group, what its destination lane's pot (real money and test money apart) still falls short of, when that holds it. On a
 * threshold schedule that is the minimum batch; on any other, what the lane's own plan needs to buy one token (ADR 0016), with the owed
 * money counted as if moving it cost all the owner allows. Read once before any transfer starts, so the groups of one lane are judged on
 * the same sum and move together.
 *
 * The sum is the pot plus what is owed to the lane from every wallet and coin of the strategy. When that is enough, it is read again
 * with only the groups that can move now (each above the smallest transfer the fee limit allows): a group too small to move justifies
 * no move of the others, or a lane would be sent a part it can't spend while the rest stays behind. The groups that could move then
 * wait for the pot; the others say their own reason (their size), and all of them go once the next deposits make up the sum.
 */
export async function potShortfalls(
  deps: { store: Store; chains: GateDeps["chains"]; scheduler: Pick<BatchScheduler, "potUsd" | "shortOnArrival"> },
  s: StrategyRow,
  lanes: LaneRef[],
  groups: Group[],
): Promise<Map<string, PotNeed>> {
  const { store, scheduler } = deps;
  const limitPct = store.getSettings().crossChain.maxBridgeFeePct;
  const routes = await laneRoutesNow(
    deps.chains,
    lanes.map((l) => l.chain),
  );
  const owed = owedByLane(store, groups);
  const out = new Map<string, PotNeed>();
  for (const o of owed.values()) {
    const lane = lanes.find((l) => l.chain === o.toChain);
    const view = lane ? laneView(s, lane) : null;
    if (!view) continue;
    const short = await potNeed(scheduler, view, o.simulated, o.usd, limitPct);
    if (short) {
      for (const key of o.keys) out.set(key, short);
      continue;
    }
    const movable = movableOwed(o.parts, routes, limitPct);
    if (movable.length === o.keys.length) continue;
    const alone = await potNeed(
      scheduler,
      view,
      o.simulated,
      movable.reduce((sum, m) => sum + m.usd, 0),
      limitPct,
    );
    if (alone) for (const m of movable) out.set(m.key, alone);
  }
  return out;
}

interface LaneDebt {
  toChain: ChainKey;
  simulated: boolean;
  /** Every group owed to the lane. */
  keys: string[];
  usd: number;
  /** The groups in a coin that moves, as the route model reads them. */
  parts: (LaneOwed & { key: string })[];
}

/** What is owed to each destination lane, real money and test money apart, from every wallet and coin. */
function owedByLane(store: Store, groups: Group[]): Map<string, LaneDebt> {
  const owed = new Map<string, LaneDebt>();
  for (const g of groups) {
    const chain = store.getWallet(g.walletId)?.chain;
    const usd = (chain ? stableUsd(chain, g.asset, g.amount) : null) ?? 0;
    const coin = chain ? StableCoin.options.find((c) => laneCoinAddress(chain, c) === g.asset) : undefined;
    const row = owed.get(laneKeyOf(g)) ?? { toChain: g.toChain, simulated: g.simulated, keys: [], usd: 0, parts: [] };
    row.keys.push(g.key);
    row.usd += usd;
    if (chain && coin) row.parts.push({ key: g.key, from: { chain, coin }, toChain: g.toChain, usd });
    owed.set(laneKeyOf(g), row);
  }
  return owed;
}

/** What a lane's pot is short of with `owedUsd` more on its way, or null when it has what it needs. */
async function potNeed(
  scheduler: Pick<BatchScheduler, "potUsd" | "shortOnArrival">,
  view: StrategyRow,
  simulated: boolean,
  owedUsd: number,
  limitPct: number,
): Promise<PotNeed | null> {
  // What arrives is the owed part less the move's cost, taken at the most the owner allows: a sum that only just reaches the
  // minimum would land below it, a paid move that buys nothing.
  const arrivesUsd = owedUsd * (1 - limitPct / 100);
  if (view.schedule.mode !== "threshold") return scheduler.shortOnArrival(view, simulated, arrivesUsd);
  // No price for the pot counts as an empty one: money never moves earlier than it is known to be needed.
  const potUsd = (await scheduler.potUsd(view, simulated)) ?? 0;
  const min = fundingWaitsForPot(view, potUsd, arrivesUsd);
  return min === null ? null : { minUsd: min, haveUsd: potUsd + arrivesUsd };
}

export const shortfallOf = (short: Map<string, PotNeed>, g: Group): PotNeed | null => short.get(g.key) ?? null;

const SWITCH_REASON: Record<LaneSwitch, string> = {
  crossChain: "cross-chain execution is off",
  autoLanes: "automatic lane transfers are off",
  killSwitch: "the emergency stop is on",
  live: "live trading is off",
  vault: "the vault is locked",
};

/** What the owner's switches say right now, or why nothing may start. */
export function startBlock(store: Store, config: Pick<Config, "allowLive">, vault: Pick<Vault, "unlocked">, paper: boolean): WaitNote | null {
  const off = laneSwitchOff(store.getSettings(), { paper, allowLive: config.allowLive, vaultUnlocked: vault.unlocked });
  return off ? { reason: SWITCH_REASON[off], wait: waitRecord(LANE_SWITCH_WAIT[off]) } : null;
}

const dayStartOf = (nowMs: number): string => `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;

/**
 * What counts against the two caps, over every live lane transfer of every strategy: the caps are checked against it (laneCapWait) and
 * the panel shows it. Paper ones count against nothing, and neither does an open proposal (PLANNED, ADR 0005): it has moved nothing,
 * and its approval checks the caps again (lane-approval.ts), so one strategy's unanswered proposal never holds another's transfers.
 */
export function laneCapUsage(store: Pick<Store, "db">, nowMs: number): LaneCapUsage {
  const sum = (sql: string, ...args: string[]) => Number((store.db.prepare(sql).get(...args) as { v: number }).v);
  return {
    inTransitUsd: sum(
      "SELECT COALESCE(SUM(usd_value), 0) v FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND state NOT IN ('PLANNED', 'DELIVERED', 'FAILED', 'SETTLED')",
    ),
    // A transfer counts on the day it was approved (by policy or by the owner), not the day it was proposed. One that never signed its
    // money transaction moved nothing and does not count against the day.
    todayUsd: sum(
      "SELECT COALESCE(SUM(usd_value), 0) v FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND COALESCE(approved_at, created_at) >= ? AND state != 'PLANNED' AND NOT (state = 'FAILED' AND source_tx_hash IS NULL)",
      dayStartOf(nowMs),
    ),
  };
}

/** Why `usd` more would break a cap (laneCapUsage), or null. */
export function laneCapWait(store: Pick<Store, "db">, cc: CrossChainSettings, usd: number, nowMs: number): WaitNote | null {
  const { inTransitUsd, todayUsd } = laneCapUsage(store, nowMs);
  if (inTransitUsd + usd > cc.maxInTransitUsd + 1e-9)
    return {
      reason: `$${usd.toFixed(2)} on top of $${inTransitUsd.toFixed(2)} in transit is over the $${cc.maxInTransitUsd} limit`,
      wait: waitRecord("inTransitCap", { haveUsd: usd }),
    };
  if (todayUsd + usd > cc.dailyTransferUsd + 1e-9)
    return {
      reason: `$${usd.toFixed(2)} on top of $${todayUsd.toFixed(2)} moved today is over the $${cc.dailyTransferUsd} daily limit`,
      wait: waitRecord("cap", { haveUsd: usd, at: new Date(Date.parse(dayStartOf(nowMs)) + 86_400_000).toISOString() }),
    };
  return null;
}

/**
 * Why a strategy's live transfers wait for the owner, or null: a proposal of it is open, or the owner said "Not now" to the last one
 * less than 6 hours ago (the cancel of a proposal: a policy transfer never approved, cancelled by the owner).
 */
export function proposalHold(store: Store, strategyId: string, nowMs: number): WaitNote | null {
  const open = store.db
    .prepare("SELECT 1 FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND strategy_id = ? AND state = 'PLANNED' LIMIT 1")
    .get(strategyId);
  if (open) return { reason: "Waits for the owner's approval of its first transfer", wait: waitRecord("approval") };
  const last = store.db
    .prepare(
      "SELECT updated_at FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND strategy_id = ? AND state = 'FAILED' AND approved_by IS NULL AND error LIKE ? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(strategyId, `${CANCELLED_BY_OWNER}%`) as { updated_at: string } | undefined;
  const again = last ? Date.parse(last.updated_at) + NOT_NOW_WAIT_MS : 0;
  if (again <= nowMs) return null;
  const at = new Date(again).toISOString();
  return { reason: `The owner said not now: proposed again after ${at.slice(11, 16)} UTC`, wait: waitRecord("declined", { at }) };
}

const FAILED_PAUSE_MS = 60_000;
const FAILED_PAUSE_CAP_MS = 30 * 60_000;

/**
 * After one transfer that failed or was refunded the next starts at once; after more in a row each waits longer, so a lane that keeps
 * failing, or one Relay keeps refunding (each try pays the origin's fees again), isn't tried every round.
 */
function failurePause(store: Store, strategyId: string, g: Group, nowMs: number): WaitNote | null {
  const { count, refunded, endedAt } = failedMovesInARow(store, [strategyId, g.walletId, g.asset, g.toChain]);
  if (count < 2 || endedAt === null) return null;
  const again = Date.parse(endedAt) + backoffMs(FAILED_PAUSE_MS, count - 1, FAILED_PAUSE_CAP_MS, 0);
  if (again <= nowMs) return null;
  const reason = refunded === count ? `Relay returned the last ${count} transfers; the next try waits` : `The last ${count} moves failed; the next try waits`;
  return { reason, wait: waitRecord("provider", { at: new Date(again).toISOString() }) };
}

/**
 * A transaction this long in flight may stay there (network fees rose above what it may pay, engine/bridge.ts waitForTx), and nothing
 * else of the wallet is signed before it is mined. Younger than this it is about to be mined, and a transfer started now signs right after it.
 */
export const NONCE_HELD_AFTER_MS = 60_000;

/**
 * Why nothing new starts from this wallet: an earlier transfer's transaction holds its nonce and is not mined. Started all the same,
 * the transfer would wait unsigned until its quote grew old, end, and be started again, for as long as the first one is stuck.
 */
function nonceHeld(store: Store, g: Group, nowMs: number): WaitNote | null {
  const held = nonceHolder(store, g.walletId, null);
  if (!held || (held.tx.sentAt !== undefined && nowMs - held.tx.sentAt < NONCE_HELD_AFTER_MS)) return null;
  return {
    reason: `Waits for the ${held.tx.label} of an earlier transfer from this wallet to be mined: nothing else is sent from the wallet before it`,
    wait: waitRecord("other"),
  };
}

/**
 * The destination's node doesn't answer, by the monitor's last look: nothing is started towards it. The money is safe either way,
 * but on a chain that is down it can be neither bought with nor withdrawn, and where it landed it still can. A transfer already
 * started is not asked: it finishes. The monitor's answer grows old (ChainRegistry.down), so this never waits on a monitor that stopped.
 */
function destinationDown(chains: GateDeps["chains"], g: Group, nowMs: number): WaitNote | null {
  const error = chains.down?.(g.toChain, nowMs);
  if (!error) return null;
  return { reason: `${CHAINS[g.toChain].name} does not answer right now: nothing is moved there until it does`, wait: waitRecord("other") };
}

/** Why a live transfer of this group would not start yet though its sum is enough: its chain is down, the wallet's nonce is held, or the lane keeps failing. */
const startPause = (deps: GateDeps, strategyId: string, g: Group, nowMs: number): WaitNote | null =>
  destinationDown(deps.chains, g, nowMs) ?? nonceHeld(deps.store, g, nowMs) ?? failurePause(deps.store, strategyId, g, nowMs);

export type Gate =
  | { open: false; blocked: boolean; note: WaitNote }
  | {
      open: true;
      paper: boolean;
      source: WalletRow;
      dest: WalletRow;
      coin: StableCoin;
      usd: number;
      /** The route the model would take: what to ask a quote for. */
      transfer: LaneTransfer;
    };

/**
 * Whether a group may be quoted and moved right now, read from the store alone: nobody is asked for anything. `blocked`: something is
 * switched off or can't work; otherwise the money just waits.
 */
export function gateOf(deps: GateDeps, s: StrategyRow, lanes: LaneRef[], g: Group, short: PotNeed | null, nowMs: number): Gate {
  const { store, chains, config, vault } = deps;
  const blocked = (reason: string, code: WaitRecord["code"]): Gate => ({ open: false, blocked: true, note: { reason, wait: waitRecord(code) } });
  const waits = (note: WaitNote): Gate => ({ open: false, blocked: false, note });

  if (!s.laneTransfers) return blocked("Moves between chains are off for this strategy", "off");
  if (s.lifecycle !== "active") return blocked("The strategy is not active", "paused");
  const source = store.getWallet(g.walletId);
  const destLane = lanes.find((l) => l.chain === g.toChain);
  const dest = destLane ? store.getWallet(destLane.walletId) : null;
  if (!source || !dest || !destLane || !lanes.some((l) => l.walletId === source.id))
    return blocked("The strategy has no wallet on one of the two chains", "wallet");
  if (!source.enabled || !dest.enabled || !source.secret || source.keySource === "contract" || !dest.secret || dest.keySource === "contract")
    return blocked("A lane wallet is disabled or can't sign", "wallet");
  if (!isRelayChain(source.chain) || !isRelayChain(dest.chain) || !chains.enabled(source.chain) || !chains.enabled(dest.chain))
    return blocked("Relay doesn't move money between these chains here", "noRoute");
  const usd = stableUsd(source.chain, g.asset, g.amount);
  const coin = StableCoin.options.find((c) => laneCoinAddress(source.chain, c) === g.asset);
  if (usd === null || !coin) return blocked("Only USDT and USDC move between chains", "noRoute");

  const settings = store.getSettings();
  const cc = settings.crossChain;
  const paperMode = settings.tradingMode === "paper" || !config.allowLive;
  const paper = g.simulated || paperMode;
  const block = startBlock(store, config, vault, paper);
  if (block) return { open: false, blocked: true, note: block };
  // Paper moves only test money: what a real deposit owes a lane stays owed until live trading (ADR 0005).
  if (!g.simulated && paperMode) return blocked("live trading is off: real money owed to a lane moves only live", "paper");
  // One proposal at a time per strategy, and none for 6 hours after the owner's "Not now"; nobody is asked for a quote meanwhile.
  const hold = paper ? null : proposalHold(store, s.id, nowMs);
  if (hold) return waits({ ...hold, wait: { ...hold.wait, haveUsd: usd } });

  // Money moves only when it is needed: a lane on a schedule can't spend it before its next buy, a threshold lane not before its pot
  // reaches the minimum batch, so it waits where it landed, grows with the next deposits, and travels in one transfer when it is
  // needed. A strategy that spends deposits as they come needs it now. Paper does the same: it rehearses what would happen.
  const nextBuy = fundingWaitsFor(store, laneView(s, destLane), nowMs);
  if (nextBuy) return waits({ reason: nextBuyReason(nextBuy), wait: waitRecord("nextBuy", { haveUsd: usd, at: nextBuy.toISOString() }) });
  if (short)
    return waits({
      reason: potReason(short.minUsd),
      wait: waitRecord("pot", { haveUsd: short.haveUsd, needUsd: short.minUsd }),
      ...(short.oneToken ? { oneToken: short.oneToken } : {}),
    });

  // The model decides only whether it is time to ask (is the sum above the smallest transfer the limit allows); the quote decides.
  // Below that nothing is asked of anyone: the next deposit changes the sum, and the next tick sees it.
  const routes = laneRoutesHeld(chains);
  const plan = planOwed([{ from: { chain: source.chain, coin }, toChain: g.toChain, usd }], routes, cc.maxBridgeFeePct, undefined, true);
  const transfer = plan.transfers[0];
  if (!transfer) {
    const w = plan.waits[0];
    return waits({ reason: w?.reason ?? "No route this engine can run", wait: w?.wait ?? waitRecord("noRoute", { haveUsd: usd }) });
  }
  const pause = paper ? null : startPause(deps, s.id, g, nowMs);
  if (pause) return waits({ ...pause, wait: { ...pause.wait, haveUsd: usd } });
  const cap = paper ? null : laneCapWait(store, cc, usd, nowMs);
  if (cap) return waits(cap);
  return { open: true, paper, source, dest, coin, usd, transfer };
}

/** What the last attempt to move a group came to, kept until it starts, its sum or the policy changes, or the money is gone. */
interface StoredOutcome extends WaitNote {
  amount: string;
  policy: string;
  attempts: number;
  /** Not asked again before this, ms. */
  retryAt: number;
}

const outcomesKey = (strategyId: string): string => `lane-waits:${strategyId}`;
const readOutcomes = (store: Store, strategyId: string): Record<string, StoredOutcome> => store.getKv(outcomesKey(strategyId)) ?? {};

export function lastOutcome(store: Store, strategyId: string, g: Group): StoredOutcome | null {
  const o = readOutcomes(store, strategyId)[g.key];
  const policy = policyHashOf(store.getSettings().crossChain, g.simulated ? "paper" : "live");
  return o && o.amount === g.amount.toString() && o.policy === policy ? o : null;
}

/** Attempts in a row that came to nothing, whatever the sum was. */
export const attemptsOf = (store: Store, strategyId: string, g: Group): number => readOutcomes(store, strategyId)[g.key]?.attempts ?? 0;

export function saveOutcome(store: Store, strategyId: string, g: Group, note: WaitNote, attempts: number, retryAt: number): void {
  const policy = policyHashOf(store.getSettings().crossChain, g.simulated ? "paper" : "live");
  store.setKv(outcomesKey(strategyId), {
    ...readOutcomes(store, strategyId),
    [g.key]: { ...note, amount: g.amount.toString(), policy, attempts, retryAt } satisfies StoredOutcome,
  });
}

/** Forgets the outcomes of groups that are gone: moved, netted, freed or withdrawn. */
export function pruneOutcomes(store: Store, strategyId: string): void {
  const stored = Object.entries(readOutcomes(store, strategyId));
  if (stored.length === 0) return;
  const live = new Set(owedGroups(store, { id: strategyId }).map((g) => g.key));
  const kept = stored.filter(([key]) => live.has(key));
  if (kept.length < stored.length) store.setKv(outcomesKey(strategyId), kept.length ? Object.fromEntries(kept) : null);
}

/** Why each of a strategy's owed groups waits right now, as the funder would say it. */
export async function groupWaits(
  deps: GateDeps & { scheduler: Pick<BatchScheduler, "potUsd" | "shortOnArrival"> },
  s: StrategyRow,
  nowMs: number,
): Promise<{ group: Group; note: WaitNote }[]> {
  const lanes = deps.store.lanesOf(s);
  const groups = owedGroups(deps.store, s);
  if (groups.length === 0) return [];
  const short = await potShortfalls(deps, s, lanes, groups);
  return groups.map((group) => {
    const gate = gateOf(deps, s, lanes, group, shortfallOf(short, group), nowMs);
    if (!gate.open) return { group, note: gate.note };
    const ready: WaitNote = {
      reason: "Moves in the next round of transfers",
      wait: waitRecord("ready", {
        haveUsd: gate.usd,
        costUsd: gate.transfer.costUsd,
        costPct: gate.transfer.costPct,
        limitPct: deps.store.getSettings().crossChain.maxBridgeFeePct,
      }),
    };
    return { group, note: lastOutcome(deps.store, s.id, group) ?? ready };
  });
}
