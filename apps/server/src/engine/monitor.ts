import { randomUUID } from "node:crypto";
import { normalizeError } from "../lib/errors.ts";
import { asScan } from "../lib/rpc-priority.ts";
import { CHAINS, formatUnits, laneCoinAddress, normalizeAsset, StableCoin, type ChainKey } from "@diversify/shared";
import { errorMessage, type ChainRegistry } from "../chains/registry.ts";
import type { ScanResult } from "../chains/types.ts";
import { leaseCovers, openLeases } from "../db/lease-store.ts";
import type { DepositRow, ExecutionRow, Store, WalletRow } from "../db/store.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import type { EventBus } from "../db/events.ts";
import { addScanGap, openMoveOn, scanGaps, type ScanGap } from "./scan-gaps.ts";
import { waitsForReserve } from "./coin-owed.ts";
import { flyingOn, inMotion, walletClaims } from "./wallet-claims.ts";
import { HELD_NOTE, holdKey, laneHolds, laneOpPaidBy, TOO_OLD_NOTE } from "./lane-holds.ts";
import { loopFailed, type Pulse, Steps } from "./loop.ts";
import { planDeposit } from "./planner.ts";
import { isPoolWallet } from "./wallet-pool.ts";
import type { PriceService } from "./prices.ts";
import { toDepositView } from "./trace.ts";
import type { ScanHealth, Waits } from "./stuck.ts";

/** Pause between two scans while a chain is still catching up: just enough to let the rest of the engine run. */
export const CATCH_UP_DELAY_MS = 50;
/** After a deposit (or at start-up) the chain is polled at the fast rate for this long. */
export const ACTIVE_WINDOW_MS = 120_000;
/** A scan position that advanced without finding a deposit is written to the database at most this often. */
export const CURSOR_PERSIST_MS = 60_000;
/** How often the monitor looks for deposit wallets that were added and still need their first scan. */
const NEW_WALLET_CHECK_MS = 3_000;
/** At most one "unexplained arrival" warning per wallet in this window (a contract that pays out often would flood the log). */
export const UNEXPLAINED_THROTTLE_MS = 5 * 60_000;

/** Driver state that belongs to a wallet's scan position (EVM: coin balance and nonce at the cursor), stored next to it. */
const probeKey = (walletId: string) => `probe:${walletId}`;

export interface PollInput {
  baseMs: number;
  idleMs: number;
  /** The last scan stopped before the chain's safe height: more blocks are waiting. */
  behind: boolean;
  /** A deposit arrived recently, or money is in motion (open executions on this chain). */
  active: boolean;
  /** Consecutive ticks that hit an RPC or scan error. */
  errorStreak: number;
}

/**
 * How long to wait before scanning a chain again. Errors back off (a failing public RPC is not hammered), a chain that is
 * behind is scanned again at once, an active one at the base rate and a quiet one at the idle rate.
 */
export function nextPollDelay(i: PollInput): number {
  if (i.errorStreak > 0) return Math.min(i.idleMs, i.baseMs * 2 ** Math.min(i.errorStreak, 8));
  if (i.behind) return CATCH_UP_DELAY_MS;
  return i.active ? i.baseMs : i.idleMs;
}

/** Blocks between a numeric scan cursor and the safe height (0 for cursors that are not plain heights). */
export function cursorLag(cursor: string, safe: bigint): bigint {
  if (!/^\d+$/.test(cursor)) return 0n;
  const lag = safe - BigInt(cursor);
  return lag > 0n ? lag : 0n;
}

export interface TickResult {
  /** No RPC or scan error in this tick. */
  ok: boolean;
  /** At least one wallet still has blocks left to scan. */
  behind: boolean;
}

export interface ChainSync {
  chain: ChainKey;
  wallets: number;
  /** starting: not scanned yet · caught_up: scanned to the safe height · catching_up: blocks left · error: last tick failed, or a wallet's scan did. */
  state: "no_wallets" | "starting" | "catching_up" | "caught_up" | "error";
  /** Blocks left to scan, summed over wallets (EVM/mock only). */
  lag: string;
  lastTickAt: string | null;
  /** Why the chain can't be read; null while only some of its wallets can't (scanHealth names them). */
  error: string | null;
}

interface ChainState {
  lastActiveAt: number;
  errorStreak: number;
  behind: boolean;
  lag: bigint;
  lastTickAt: number | null;
  caughtUp: boolean;
  error: string | null;
  /** Unix ms of the last tick without an error, or of the start of this process. */
  lastOkAt: number;
  /** The kind of failure of the chain's nodes the owner was told of; null while they answer. */
  told: string | null;
}

/**
 * One polling loop per chain. Each tick scans every enabled deposit wallet from its persisted cursor
 * to the chain's safe height; deposits, their planned executions and the new cursor are committed
 * in one transaction, so a restart resumes exactly where the last committed scan ended.
 *
 * Pace: a chain that is behind (after downtime) is scanned back to back; a quiet one slows to the idle rate;
 * a deposit or an open execution brings it back to the base rate. A cursor that moved without finding anything is
 * kept in memory and written at most once a minute (and on shutdown): losing it only means re-scanning a few blocks,
 * and deposits are deduplicated on insert, so nothing can be processed twice.
 */

/**
 * What to record for blocks nobody could read. Nothing (an empty gap) when the balances prove that none of the tokens whose deposits
 * count arrived there: each is exactly what the pots, and the deposits just read after those blocks, account for. Money in motion
 * (`flying`) proves nothing: a trade may have left already or not, and that can hide a deposit as large.
 */
function gapOf(
  walletId: string,
  range: Pick<ScanGap, "from" | "to">,
  balances: ScanResult["balances"],
  claimed: ReadonlyMap<string, bigint>,
  flying: ReadonlyMap<string, bigint>,
): ScanGap {
  const gap: ScanGap = { walletId, from: range.from, to: range.to, at: Date.now(), above: [], unclear: balances ? [] : [null] };
  for (const [asset, held] of balances ?? []) {
    const over = held === null || (flying.get(asset) ?? 0n) > 0n ? null : held - (claimed.get(asset) ?? 0n);
    if (over === null || over < 0n) gap.unclear.push(asset);
    else if (over > 0n) gap.above.push({ asset, amount: over.toString() });
  }
  return gap;
}

/** After a trade the balance at the safe height may still be of before it: nothing is compared for this long. */
const SETTLED_FOR_MS = 10 * 60_000;

/** Blocks nobody can read are not left out while a transfer between chains may have been paid in them (openMoveOn). */
class WaitsForMove extends Error {
  readonly move: Waits;
  constructor(message: string, move: Waits) {
    super(message);
    this.move = move;
  }
}

/** A deposit wallet whose strategies are all off (or closed), with nothing in flight, is scanned at most this often. */
const IDLE_WALLET_SCAN_MS = 10 * 60_000;
export class DepositMonitor {
  /** Each chain's next scan and when it is due. */
  private timers = new Map<ChainKey, { timer: NodeJS.Timeout; dueAt: number }>();
  /** When each chain's last scan began. */
  private scanBeganAt = new Map<ChainKey, number>();
  private running = new Set<ChainKey>();
  private readonly steps = new Steps();
  private inflight = new Set<Promise<unknown>>();
  private states = new Map<ChainKey, ChainState>();
  private pending = new Map<string, { base: string | null; cursor: string; probe: string | null }>();
  private persistedAt = new Map<string, number>();
  /** Wallets scanned (or tried) at least once by this process: only the others are woken early. */
  private attempted = new Set<string>();
  /** When each wallet was last scanned: a wallet whose strategies are all off is scanned less often (see IDLE_WALLET_SCAN_MS). */
  private lastScanAt = new Map<string, number>();
  /** When each wallet was last scanned without trouble. */
  private readAt = new Map<string, number>();
  private watcher: NodeJS.Timeout | null = null;
  private stopped = true;
  /** Deposits held for a transfer, not announced yet (null: not read from the database). Announced if it lets them go. */
  private held: Set<string> | null = null;
  private store: Store;
  private chains: ChainRegistry;
  private bus: EventBus;
  private prices: PriceService;
  private catalog: TokenCatalog;
  private pollMs: number;
  private pollIdleMs: number;
  private onCredited: () => void;
  private onHeld: (walletId: string) => void;

  constructor(deps: {
    store: Store;
    chains: ChainRegistry;
    bus: EventBus;
    prices: PriceService;
    catalog: TokenCatalog;
    pollMs: number;
    pollIdleMs?: number;
    /** A deposit that counts was stored, with its credits: what spends them can start now. */
    onCredited?: () => void;
    /** A payment was stored held on this wallet: it may be the fill or the refund a lane transfer waits for (lane-holds.ts). */
    onHeld?: (walletId: string) => void;
  }) {
    this.onCredited = deps.onCredited ?? (() => undefined);
    this.onHeld = deps.onHeld ?? (() => undefined);
    this.catalog = deps.catalog;
    this.store = deps.store;
    this.chains = deps.chains;
    this.bus = deps.bus;
    this.prices = deps.prices;
    this.pollMs = deps.pollMs;
    this.pollIdleMs = Math.max(deps.pollIdleMs ?? deps.pollMs, deps.pollMs);
  }

  start(): void {
    this.stopped = false;
    for (const chain of Object.keys(CHAINS) as ChainKey[]) {
      if (!this.chains.enabled(chain)) continue;
      this.state(chain).lastActiveAt = Date.now();
      this.schedule(chain, 0);
    }
    this.watcher = setInterval(() => {
      try {
        this.wakeNewWallets();
      } catch (err) {
        loopFailed(this.bus, "deposit_scan")(err);
      }
    }, NEW_WALLET_CHECK_MS);
    this.watcher.unref();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t.timer);
    this.timers.clear();
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
  }

  /** Waits (up to timeoutMs) for scans in progress, then writes the scan positions that are only in memory. */
  async drain(timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)));
    await Promise.race([Promise.allSettled([...this.inflight]), timeout]);
    clearTimeout(timer);
    if (this.inflight.size === 0) this.flushCursors();
  }

  /** Scans a chain soon and keeps it at the fast rate for a while (a wallet was added, the owner is looking). False: not now (see kick). */
  boost(chain: ChainKey): boolean {
    const state = this.state(chain);
    state.lastActiveAt = Date.now();
    return this.kick(chain);
  }

  /** Each chain's last finished tick, and its oldest wallet scan still open, epoch ms. */
  pulses(): (Pulse & { chain: ChainKey })[] {
    return (Object.keys(CHAINS) as ChainKey[])
      .filter((chain) => this.chains.enabled(chain))
      .map((chain) => ({ chain, lastTickAt: this.state(chain).lastTickAt, openSince: this.steps.oldest(`${chain}:`) }));
  }

  /** Per-chain progress for readiness checks and the status endpoint. */
  syncStatus(): ChainSync[] {
    const out: ChainSync[] = [];
    for (const chain of Object.keys(CHAINS) as ChainKey[]) {
      if (!this.chains.enabled(chain)) continue;
      const deposit = this.depositWallets(chain);
      const wallets = deposit.length;
      const s = this.state(chain);
      const state: ChainSync["state"] =
        wallets === 0
          ? "no_wallets"
          : s.error || deposit.some((w) => this.failing.has(w.id)) // an on-demand engine must not stop with one of them unread
            ? "error"
            : s.lastTickAt === null
              ? "starting"
              : s.behind
                ? "catching_up"
                : s.caughtUp
                  ? "caught_up"
                  : "starting";
      out.push({
        chain,
        wallets,
        state,
        lag: s.lag.toString(),
        lastTickAt: s.lastTickAt === null ? null : new Date(s.lastTickAt).toISOString(),
        error: s.error,
      });
    }
    return out;
  }

  /** Wallets whose last scan failed, or could not read their earlier blocks: why, and since when. */
  private failing = new Map<string, { error: string; code: string | null; since: number; waits?: Waits; told?: string; tries?: number; nextAt?: number }>();

  /** How long deposits have gone unread, for engine/stuck.ts: of a whole chain, or of single wallets when the others of the chain are read. */
  scanHealth(): ScanHealth[] {
    return (Object.keys(CHAINS) as ChainKey[])
      .filter((chain) => this.chains.enabled(chain) && this.depositWallets(chain).length > 0)
      .flatMap((chain): ScanHealth[] => {
        const { lastOkAt, error } = this.state(chain);
        const wallets = this.depositWallets(chain);
        const single = wallets.flatMap((w) => {
          const f = this.failing.get(w.id);
          return f ? [{ chain, walletId: w.id, lastOkAt: f.since, error: f.error, waits: f.waits }] : [];
        });
        // One that waits for a transfer is always named: nothing is wrong with the chain, and only the owner may be able to end it.
        const waits = single.filter((f) => f.waits);
        return single.length > 0 && (!error || waits.some((f) => f.error === error)) ? single : [{ chain, lastOkAt, error }, ...waits];
      });
  }

  private state(chain: ChainKey): ChainState {
    let s = this.states.get(chain);
    if (!s) {
      s = { lastActiveAt: 0, errorStreak: 0, behind: false, lag: 0n, lastTickAt: null, caughtUp: false, error: null, lastOkAt: Date.now(), told: null };
      this.states.set(chain, s);
    }
    return s;
  }

  private depositWallets(chain: ChainKey): WalletRow[] {
    return this.store.listWallets().filter((w) => w.chain === chain && w.enabled && w.role === "deposit");
  }

  private schedule(chain: ChainKey, delay: number): void {
    if (this.stopped) return;
    this.timers.set(chain, { timer: setTimeout(() => void this.loop(chain), delay), dueAt: Date.now() + delay });
  }

  private async loop(chain: ChainKey): Promise<void> {
    let delay = this.pollIdleMs;
    try {
      delay = this.delayAfter(chain, await this.tick(chain, { scheduled: true }));
    } catch (err) {
      loopFailed(this.bus, "deposit_scan")(err);
    }
    this.schedule(chain, delay);
  }

  private delayAfter(chain: ChainKey, result: TickResult): number {
    if (chain === "mock") return 1000;
    const s = this.state(chain);
    const active = Date.now() - s.lastActiveAt < ACTIVE_WINDOW_MS || this.store.activeExecutionCount(chain) > 0;
    const delay = nextPollDelay({ baseMs: this.pollMs, idleMs: this.pollIdleMs, behind: result.behind, active, errorStreak: s.errorStreak });
    const pause = this.scanPause(chain);
    if (pause > delay)
      this.bus.logThrottled(
        `scanslow:${chain}`,
        24 * 60 * 60_000,
        "warn",
        "monitor.slow",
        `${CHAINS[chain].name}: deposit scans use your own RPC endpoint and run less often to spare its quota: a deposit may take up to 5 minutes to show`,
        { chain },
      );
    return Math.max(delay, pause);
  }

  private neverScanned(w: WalletRow): boolean {
    return !this.attempted.has(w.id) && this.store.getCursor(w.id) === null;
  }

  private scanPause(chain: ChainKey): number {
    return this.chains.get(chain).scanPauseMs?.(this.scanBeganAt.get(chain) ?? 0) ?? 0;
  }

  /**
   * Brings a chain's next scan forward to now, or to when the own endpoint affords it, and never pushes it back: wake-ups come more often
   * than that pause ends. A wallet never scanned doesn't wait for it. False when it can't: one is running, or every wallet failed and
   * waits for its next try (a wake-up must not wear that wait down; the chain's own timer ends with it).
   */
  private kick(chain: ChainKey): boolean {
    if (this.stopped || this.running.has(chain) || !this.chains.enabled(chain)) return false;
    const wallets = this.depositWallets(chain);
    if (wallets.length > 0 && wallets.every((w) => (this.failing.get(w.id)?.nextAt ?? 0) > Date.now())) return false;
    const next = this.timers.get(chain);
    if (next) clearTimeout(next.timer);
    const pause = wallets.some((w) => this.neverScanned(w)) ? 0 : this.scanPause(chain);
    this.schedule(chain, Math.min(pause, Math.max(0, (next?.dueAt ?? Infinity) - Date.now())));
    return true;
  }

  /**
   * A deposit wallet that was just added gets its first scan right away, not after an idle wait: the first scan fixes the
   * point deposits count from. A wallet whose first scan keeps failing is left to the normal back-off.
   */
  private wakeNewWallets(): void {
    if (this.stopped) return;
    for (const chain of Object.keys(CHAINS) as ChainKey[]) {
      if (!this.chains.enabled(chain) || this.running.has(chain)) continue;
      if (this.depositWallets(chain).some((w) => this.neverScanned(w))) this.kick(chain);
    }
  }

  /** Scans one chain now. Exposed for tests and the "rescan" action. */
  async tick(chain: ChainKey, opts: { scheduled?: boolean } = {}): Promise<TickResult> {
    if (this.running.has(chain)) return { ok: true, behind: this.state(chain).behind };
    const run = this.runTick(chain, opts.scheduled === true);
    this.inflight.add(run);
    try {
      return await run;
    } finally {
      this.inflight.delete(run);
    }
  }

  /** A whole scan of the wallet's chain that starts after the call; false when it did not read all of this wallet. */
  async rescan(wallet: WalletRow): Promise<boolean> {
    // One under way may have passed this wallet already.
    while (this.running.has(wallet.chain)) await Promise.race(this.inflight);
    const { ok, behind } = await this.tick(wallet.chain);
    // One that is disabled or takes no deposits is in no scan.
    return ok && !behind && !this.failing.has(wallet.id) && this.depositWallets(wallet.chain).some((w) => w.id === wallet.id);
  }

  /** Deposits of a wallet were stored: what spends the ones that count, and what waits for a held one, can go on now. */
  private tellStored(wallet: WalletRow, rows: DepositRow[]): void {
    if (rows.some((d) => d.status === "confirmed")) this.onCredited();
    if (rows.some((d) => d.status === "pending" && d.note === HELD_NOTE)) this.onHeld(wallet.id);
  }

  /** Every wallet a strategy takes deposits on: its own, and each lane's. */
  private walletsOf(s: { id: string; chain: ChainKey; walletId: string }): string[] {
    return [s.walletId, ...this.store.lanesOf(s).map((l) => l.walletId)];
  }

  private async runTick(chain: ChainKey, scheduled = false): Promise<TickResult> {
    const state = this.state(chain);
    const wallets = this.depositWallets(chain);
    if (wallets.length === 0) {
      Object.assign(state, { behind: false, lag: 0n, caughtUp: true, error: null, errorStreak: 0 });
      return { ok: true, behind: false };
    }
    this.scanBeganAt.set(chain, Date.now());
    // Before the chain counts as running: if this read failed after it, no later tick would scan the chain.
    this.held ??= new Set(
      (this.store.db.prepare("SELECT id FROM deposits WHERE status = 'pending' AND note = ?").all(HELD_NOTE) as { id: string }[]).map((r) => r.id),
    );
    this.running.add(chain);
    for (const w of wallets) this.attempted.add(w.id);
    let ok = true;
    let behind = false;
    let lag = 0n;
    let unread: string | null = null;
    const failed: { wallet: WalletRow; err: unknown }[] = [];
    try {
      const driver = this.chains.get(chain);
      if (driver.setWatchedTokens) {
        const ids = new Set(wallets.map((w) => w.id));
        const onThisChain = this.store.listStrategies().filter((s) => this.walletsOf(s).some((id) => ids.has(id)));
        driver.setWatchedTokens([
          ...onThisChain.flatMap((s) => s.triggerAssets.filter((a) => a !== "*")),
          // A lane's wallet takes deposits in USDT and USDC, whatever the strategy's trigger list names on its own chain.
          ...(onThisChain.some((s) => this.store.lanesOf(s).length > 0) ? StableCoin.options.flatMap((c) => laneCoinAddress(chain, c) ?? []) : []),
        ]);
      }
      // Background like the scan it bounds: the monitor's timer asks, nobody waits.
      const safe = await this.steps.take(`${chain}:height`, () => asScan(() => driver.getSafeHeight()));
      if (safe === undefined) throw new Error("The question for the newest block does not return");
      this.chains.reportOk(chain, safe);
      state.told = null;
      // Wallets whose strategies are all off, with nothing of theirs in flight, are scanned every IDLE_WALLET_SCAN_MS:
      // deposits to them are still recorded, but nothing waits on them, so they don't cost an active strategy's RPC budget.
      const strategies = this.store.listStrategies();
      const investing = new Set(strategies.filter((s) => s.enabled).flatMap((s) => this.walletsOf(s)));
      // Only wallets whose strategies are all off (or closed), and the free ones of the pool (a new strategy's lease ends that at once);
      // any other wallet with no strategy yet is where the owner may start one.
      const withStrategies = new Set(strategies.flatMap((s) => this.walletsOf(s)));
      const busy = new Set(
        this.store
          .executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"])
          .filter((e) => !waitsForReserve(e))
          .map((e) => e.walletId),
      );
      for (const wallet of wallets) {
        const idle =
          (withStrategies.has(wallet.id) || isPoolWallet(wallet)) &&
          !investing.has(wallet.id) &&
          !busy.has(wallet.id) &&
          this.store.getCursor(wallet.id) !== null;
        // Only the timer's scans thin out; a rescan asked for (and the first scan of a wallet) always reads everything.
        if (scheduled && idle && Date.now() - (this.lastScanAt.get(wallet.id) ?? 0) < IDLE_WALLET_SCAN_MS) continue;
        // One that keeps failing waits longer each time, like a failing chain, whatever the pace of the others.
        const failure = this.failing.get(wallet.id);
        if (scheduled && failure?.nextAt && Date.now() < failure.nextAt && wallets.some((w) => !this.failing.has(w.id))) continue;
        this.lastScanAt.set(wallet.id, Date.now());
        try {
          const left = await this.steps.take(`${chain}:${wallet.id}`, () => this.scanWallet(wallet, safe));
          if (left === undefined) throw new Error("The scan of this wallet does not return");
          if (left > 0n) {
            behind = true;
            this.lastScanAt.delete(wallet.id); // it only catches up if it is scanned on, idle or not
          }
          lag += left;
        } catch (err) {
          const waits = err instanceof WaitsForMove ? err.move : undefined;
          const code = waits ? "waits_for_move" : normalizeError(err).code;
          const known = this.failing.get(wallet.id);
          const since = known?.since ?? this.readAt.get(wallet.id) ?? state.lastOkAt;
          const tries = (known?.tries ?? 0) + 1;
          const wait = nextPollDelay({ baseMs: this.pollMs, idleMs: this.pollIdleMs, behind: false, active: false, errorStreak: tries });
          this.failing.set(wallet.id, { error: errorMessage(err), code, since, waits, told: known?.told, tries, nextAt: Date.now() + wait });
          if (known?.told !== code) failed.push({ wallet, err });
        }
      }
      // A chain is broken when none of its wallets can be read: one that can't is that wallet's trouble, and the others go on.
      const broken = wallets.map((w) => this.failing.get(w.id)).filter((f) => f !== undefined);
      const all = broken.length === wallets.length;
      if (all) {
        unread = broken[0]!.error;
        ok = broken.some((f) => f.code === null); // only behind: the node answers, no need to back off
      }
      // Told when it starts, and again only if the reason changes. One line per chain and kind of failure, counting the wallets it hit:
      // twenty identical scan errors read as one.
      for (const { wallet, err } of failed) {
        const n = normalizeError(err);
        const message = all
          ? `${CHAINS[chain].name} deposit scan: ${errorMessage(err)}`
          : `${wallet.label}: deposits can't be read, the other ${CHAINS[chain].name} wallets are fine: ${errorMessage(err)}`;
        const told = this.bus.logThrottled(`scan:${wallet.id}`, 60_000, "warn", "monitor.scan", message, {
          walletId: wallet.id,
          chain,
          code: n.code,
          detail: n.detail,
          groupKey: `monitor.scan|${chain}|${n.code}`,
        });
        const failure = this.failing.get(wallet.id)!;
        if (told) failure.told = failure.code ?? undefined;
      }
    } catch (err) {
      ok = false;
      unread = errorMessage(err);
      this.chains.reportError(chain, err);
      const { code } = normalizeError(err);
      const message = `${CHAINS[chain].name} RPC error: ${errorMessage(err)}`;
      if (state.told !== code && this.bus.logThrottled(`chain:${chain}`, 60_000, "warn", "monitor.rpc", message, { chain })) state.told = code;
    } finally {
      this.running.delete(chain);
    }
    await this.announceReleased();
    state.lastTickAt = Date.now();
    state.behind = behind;
    state.lag = lag;
    state.errorStreak = ok ? 0 : state.errorStreak + 1;
    state.error = unread;
    if (!unread) state.lastOkAt = Date.now();
    state.caughtUp = ok && !behind;
    if (behind && ok && lag > 0n)
      this.bus.logThrottled(`catchup:${chain}`, 30_000, "info", "monitor.catchup", `${CHAINS[chain].name}: catching up, ${lag.toString()} blocks behind`, {
        chain,
        lag: lag.toString(),
      });
    return { ok, behind };
  }

  /** Scans one wallet and returns how many blocks are still left to scan (0 = at the safe height). */
  private async scanWallet(wallet: WalletRow, safe: bigint): Promise<bigint> {
    const driver = this.chains.get(wallet.chain);
    const stored = this.store.getCursor(wallet.id);
    const held = this.pending.get(wallet.id);
    // An in-memory position is only trusted while the database still holds what it was based on (tests and tools may reset it).
    const useHeld = held !== undefined && held.base === stored;
    const cursor = useHeld ? held.cursor : stored;
    const probe = useHeld ? held.probe : this.store.getKv<string>(probeKey(wallet.id));
    // Vault wallets: our operator sends the swaps whose output lands in the vault — never count those as deposits.
    const ignoreSenders = wallet.keySource === "contract" && wallet.vault ? [wallet.vault.operator] : [];
    const compare = this.uncomparedGap(wallet.id) !== undefined;
    const result = await driver.scanDeposits(wallet.address, cursor, safe, { ignoreSenders, probe, ...(compare ? { compare } : {}) });
    if (!this.store.getWallet(wallet.id)) return 0n; // removed while the chain was read
    this.assertNoOpenMove(wallet, result);
    const nextProbe = result.probe ?? null;
    if (result.behind)
      this.failing.set(wallet.id, {
        error: result.behind,
        code: null,
        since: this.failing.get(wallet.id)?.since ?? this.readAt.get(wallet.id) ?? this.state(wallet.chain).lastOkAt,
      });
    else {
      this.failing.delete(wallet.id);
      this.readAt.set(wallet.id, Date.now());
    }
    const maxAgeMs = this.store.getSettings().maxDepositAgeSec * 1000;

    // Moving past a range nobody can read any more is written at once, with the event that says so: never only in memory.
    const writeDue =
      result.unchecked !== undefined ||
      result.balances !== undefined ||
      result.deposits.length > 0 ||
      stored === null ||
      Date.now() - (this.persistedAt.get(wallet.id) ?? 0) >= CURSOR_PERSIST_MS;
    if (!writeDue) {
      if (result.cursor !== cursor || nextProbe !== probe) this.pending.set(wallet.id, { base: stored, cursor: result.cursor, probe: nextProbe });
      this.warnUnexplained(wallet, result);
      return cursorLag(result.cursor, safe);
    }

    const own = new Map<string, ExecutionRow>();
    let gap: ScanGap | null = null;
    const rows = this.store.transaction(() => {
      const lost = result.unchecked
        ? { from: result.unchecked.from.toString(), to: result.unchecked.to.toString() }
        : result.balances && this.uncomparedGap(wallet.id);
      const claimed = lost ? walletClaims(this.store, wallet.id) : new Map<string, bigint>();
      const out: DepositRow[] = [];
      // Money a lane transfer of ours may still pay into this wallet is not a deposit (engine/lane-holds.ts): read once per scan.
      const holds = result.deposits.length > 0 ? laneHolds(this.store) : new Set<string>();
      for (const d of result.deposits) {
        // The output of one of our own buys or forwards (a direct delivery to this wallet, or a forward from another of ours) is
        // not money that arrived: planning it would buy with what a buy just delivered, and again with that, in a chain.
        const ours = this.ownDelivery(wallet.chain, d.txHash);
        // The fill or the refund of a lane transfer whose transaction the engine already knows: not money that arrived either.
        const laneOp = ours ? null : laneOpPaidBy(this.store, d.txHash);
        const asset = normalizeAsset(wallet.chain, d.asset);
        // Otherwise it waits (status pending, noted) until the transfer learns which transaction paid it, then is released or ignored.
        // Whatever its age: an old one marked ignored here could never be settled as the transfer's money.
        const held = ours === null && laneOp === null && holds.has(holdKey(wallet.id, asset));
        const stale = !held && d.timestamp !== null && Date.now() - d.timestamp > maxAgeMs;
        const ignored = stale || ours !== null || laneOp !== null;
        const row = this.store.insertDeposit({
          chain: wallet.chain,
          walletId: wallet.id,
          txHash: d.txHash,
          logIndex: d.logIndex,
          asset,
          amount: d.amount.toString(),
          fromAddress: d.from,
          blockNumber: d.height.toString(),
          blockTime: d.timestamp,
          status: ignored ? "ignored" : held ? "pending" : "confirmed",
          note: ours
            ? `Delivered by your own ${ours.kind === "forward" ? "transfer" : "buy"}; not a deposit`
            : laneOp
              ? `lane:${laneOp}`
              : stale
                ? TOO_OLD_NOTE
                : held
                  ? HELD_NOTE
                  : null,
          usdValue: null,
          simulated: false,
        });
        if (!row) continue; // already known: dedupe
        if (ours) own.set(row.id, ours);
        out.push(row);
        if (laneOp === null) claimed.set(asset, (claimed.get(asset) ?? 0n) + d.amount); // seen now, so not from the blocks nobody could read
        planDeposit(this.store, wallet, row); // only confirmed deposits are planned (a held one waits, see lane-holds.ts)
        if (!ignored && !held) this.warnUnowned(wallet, row);
      }
      if (result.cursor !== stored) this.store.setCursor(wallet.id, result.cursor);
      this.storeProbe(wallet.id, nextProbe);
      if (lost) {
        const found = gapOf(wallet.id, lost, result.balances, claimed, flyingOn(this.store, wallet.id));
        addScanGap(this.store, found);
        if (result.unchecked && found.above.length + found.unclear.length > 0) gap = found; // one compared later was told already
      }
      return out;
    });
    this.pending.delete(wallet.id);
    this.persistedAt.set(wallet.id, Date.now());
    if (rows.length > 0) this.state(wallet.chain).lastActiveAt = Date.now();
    this.tellStored(wallet, rows);

    if (gap) await this.warnUnchecked(wallet, gap);
    this.warnUnexplained(wallet, result);
    for (const d of rows) {
      const ours = own.get(d.id);
      if (ours)
        this.bus.log(
          "info",
          "monitor.own_delivery",
          `${wallet.label}: ${d.asset} arrived from your own ${ours.kind === "forward" ? "transfer" : "buy"} ${d.txHash}; not counted as a deposit`,
          { walletId: wallet.id, depositId: d.id, executionId: ours.id, chain: wallet.chain, txHash: d.txHash },
        );
      else await this.announce(wallet, d);
    }
    return cursorLag(result.cursor, safe);
  }

  /**
   * Money that arrived on a wallet no strategy has, or before the one that has it took the address (ADR 0014): it is recorded, never
   * invested and never sent back to its sender by itself. The owner is told once, with the deposit, and decides.
   */
  private warnUnowned(wallet: WalletRow, row: DepositRow): void {
    const live = openLeases(this.store.db, wallet.id).flatMap((l) => this.store.getStrategy(l.strategyId) ?? []);
    const running = live.filter((s) => s.lifecycle !== "closing");
    if (running.some((s) => leaseCovers(this.store.db, s.id, wallet.id, row))) return;
    const closed = this.store.strategiesOnWallet(wallet.id, { records: true }).some((s) => s.lifecycle === "closing" || s.lifecycle === "archived");
    if (running.length === 0 && !closed && !isPoolWallet(wallet)) return;
    const message =
      running.length > 0
        ? `Funds arrived on ${wallet.label} before '${running[0]!.name}' got its address: they stay on the wallet and are not invested. Use them from the strategy ("Use wallet balance") or send them.`
        : closed
          ? `Funds arrived on ${wallet.label}, the wallet of a closed strategy: they stay on the wallet and are not invested. Send them or start a strategy on it.`
          : `Funds arrived on ${wallet.label}, a wallet no strategy uses: they stay on the wallet and are not invested. Send them or start a strategy on it.`;
    this.bus.log("warn", "deposit.closed_wallet", message, { walletId: wallet.id, depositId: row.id, asset: row.asset, amount: row.amount });
  }

  /** The buy or forward of ours that sent this transaction, if it is one. Withdrawals are the owner's own moves and stay as they are. */
  private ownDelivery(chain: ChainKey, txHash: string): ExecutionRow | null {
    const e = this.store.executionByTxHash(chain, txHash);
    return e && (e.kind === "auto_buy" || e.kind === "manual_buy" || e.kind === "forward") ? e : null;
  }

  /** The wallet's lost blocks whose balances were never compared, once nothing of it is or just was in motion. */
  private uncomparedGap(walletId: string): ScanGap | undefined {
    const gap = scanGaps(this.store).find((g) => g.walletId === walletId && g.kind === undefined && g.unclear.includes(null));
    if (!gap || inMotion(this.store, walletId)) return undefined;
    const since = new Date(Date.now() - SETTLED_FOR_MS).toISOString();
    return this.store.db
      .prepare(
        "SELECT 1 FROM executions WHERE wallet_id = ? AND updated_at > ? AND NOT (status = 'pending' AND COALESCE(json_extract(params, '$.waitingFor'), '') = 'reserve') LIMIT 1",
      )
      .get(walletId, since)
      ? undefined
      : gap;
  }

  /**
   * What of a balance the wallet's scan has seen, for a funding: money that arrived after it is a deposit the scan will credit, and must
   * not be credited from the balance as well. Fixed at the call, before the balance is read. The answer is null while that can't be told
   * (ChainDriver.getScannedBalance), and before the first scan. No answer at all (null instead of a function): the driver keeps no such
   * positions.
   */
  scannedBalance(wallet: WalletRow): ((asset: string, balance: bigint) => Promise<bigint | null>) | null {
    const driver = this.chains.get(wallet.chain);
    const stored = this.store.getCursor(wallet.id);
    const held = this.pending.get(wallet.id);
    const { cursor, probe } = held?.base === stored ? held : { cursor: stored, probe: this.store.getKv<string>(probeKey(wallet.id)) };
    const read = driver.getScannedBalance?.bind(driver);
    if (!read) return null;
    if (cursor === null) return async () => null;
    // A vault's money is moved by its operator (the buys) and its owner (withdrawals).
    const senders = wallet.vault ? [wallet.vault.operator, wallet.vault.owner] : [wallet.address];
    const maxAgeMs = this.store.getSettings().maxDepositAgeSec * 1000;
    return (asset, balance) => read(wallet.address, asset, { cursor, probe, maxAgeMs }, senders, balance);
  }

  private async warnUnchecked(wallet: WalletRow, range: ScanGap): Promise<void> {
    const chain = CHAINS[wallet.chain];
    const amounts = await Promise.all(
      range.above.map(async (a) => {
        const decimals = await this.catalog.decimals(wallet.chain, a.asset).catch(() => null);
        const symbol = await this.catalog.symbol(wallet.chain, a.asset);
        return decimals === null ? symbol : `${formatUnits(BigInt(a.amount), decimals)} ${symbol}`;
      }),
    );
    this.bus.log(
      "warn",
      "monitor.unchecked",
      amounts.length > 0
        ? `${wallet.label} (${wallet.address}): ${chain.name} blocks ${range.from} to ${range.to} were not checked for deposits, no node keeps them any more. If you sent money in that time, look at the wallet and use 'Use wallet balance' to invest it. The wallet holds more than the books know: ${amounts.join(", ")}.`
        : `${wallet.label} (${wallet.address}): ${chain.name} blocks ${range.from} to ${range.to} were not checked for deposits, no node keeps them any more. If you sent money in that time, look at the wallet and use 'Use wallet balance' to invest it.`,
      { walletId: wallet.id, address: wallet.address, chain: wallet.chain, from: range.from, to: range.to, above: amounts },
    );
  }

  /** Blocks nobody can read are not left out while a transfer of ours may have been paid in them. */
  private assertNoOpenMove(wallet: WalletRow, result: ScanResult): void {
    const move = result.unchecked && openMoveOn(this.store, wallet.id);
    if (move)
      throw move.kind === "lane"
        ? new WaitsForMove(
            `${wallet.label} waits for transfer ${move.id} (${CHAINS[move.sourceChain].name} to ${CHAINS[move.destChain].name}): it may have been paid in blocks ${result.unchecked!.from} to ${result.unchecked!.to}, which no node keeps any more. If the transfer has stopped, mark it as lost: what did arrive is then listed in the Books window. Or add a node that keeps older blocks.`,
            "lane",
          )
        : new WaitsForMove(
            `${wallet.label} waits for transfer ${move.id} (${CHAINS[move.sourceChain].name} to ${CHAINS[move.destChain].name}): it may have been paid in blocks ${result.unchecked!.from} to ${result.unchecked!.to}, which no node keeps any more. If the transfer has stopped, open it to see why. Or add a node that keeps older blocks.`,
            "own",
          );
  }

  /** Coin that arrived without a visible transfer is never credited as a deposit: the owner is told, and can invest it by hand. */
  private warnUnexplained(wallet: WalletRow, result: ScanResult): void {
    const found = result.unexplained;
    if (!found) return;
    const meta = CHAINS[wallet.chain];
    const amount = formatUnits(found.amount, meta.nativeDecimals);
    this.bus.logThrottled(
      `unexplained:${wallet.id}`,
      UNEXPLAINED_THROTTLE_MS,
      "warn",
      "monitor.unexplained",
      `${amount} ${meta.nativeSymbol} arrived on ${wallet.label} without a visible transfer (likely an internal transfer). It was not invested automatically — use 'Use wallet balance' to invest it.`,
      { walletId: wallet.id, chain: wallet.chain, amount: found.amount.toString(), height: found.height.toString() },
    );
  }

  private storeProbe(walletId: string, probe: string | null): void {
    if (probe !== this.store.getKv<string>(probeKey(walletId))) this.store.setKv(probeKey(walletId), probe);
  }

  /** Writes every scan position that is only held in memory (shutdown, tests). */
  flushCursors(): void {
    for (const [walletId, held] of this.pending) {
      if (this.store.getCursor(walletId) !== held.base || !this.store.getWallet(walletId)) continue;
      this.store.transaction(() => {
        this.store.setCursor(walletId, held.cursor);
        this.storeProbe(walletId, held.probe);
      });
    }
    this.pending.clear();
  }

  /** Records a test deposit on a real chain. Its executions are always paper trades. */
  simulate(wallet: WalletRow, asset: string, amount: bigint): DepositRow {
    const row = this.store.transaction(() => {
      const d = this.store.insertDeposit({
        chain: wallet.chain,
        walletId: wallet.id,
        txHash: `sim:${randomUUID()}`,
        logIndex: 0,
        asset: normalizeAsset(wallet.chain, asset),
        amount: amount.toString(),
        fromAddress: null,
        blockNumber: "0",
        blockTime: Date.now(),
        status: "confirmed",
        note: "Simulated deposit",
        usdValue: null,
        simulated: true,
      })!;
      planDeposit(this.store, wallet, d); // pots fed by simulated deposits are always spent as paper trades
      return d;
    });
    this.onCredited();
    void this.announce(wallet, row);
    return row;
  }

  /** A held deposit that was not a transfer's payout after all is a deposit: it is announced now. */
  private async announceReleased(): Promise<void> {
    for (const id of this.held ?? []) {
      const d = this.store.getDeposit(id);
      if (d?.status === "pending") continue;
      this.held!.delete(id);
      const wallet = d && this.store.getWallet(d.walletId);
      if (d && wallet && (d.status === "confirmed" || d.note === TOO_OLD_NOTE)) await this.announce(wallet, d);
    }
  }

  private async announce(wallet: WalletRow, d: DepositRow): Promise<void> {
    const usd = await this.prices.valueUsd(d.chain, d.asset, BigInt(d.amount)).catch(() => null);
    if (usd !== null) this.store.setDepositUsd(d.id, usd);
    const deposit = this.store.getDeposit(d.id)!;
    // Read before publishing: without the decimals an amount is base units, which nobody may be shown.
    const decimals = await this.catalog.decimals(d.chain, d.asset).catch(() => null);
    const symbol = await this.catalog.symbol(d.chain, d.asset);
    const view = { ...toDepositView(this.store, deposit), symbol: decimals === null ? null : symbol, decimals };
    this.bus.publish({ type: "deposit", deposit: view });
    const amount = decimals === null ? `an unknown token (${symbol})` : `${formatUnits(d.amount, decimals)} ${symbol}`;
    if (view.lane) {
      // Not a deposit: its own event type, so neither Telegram nor the log calls it one.
      if (view.lane.moveId === null) this.held?.add(d.id);
      this.bus.log(
        "info",
        "monitor.lane_arrival",
        `${amount} arrived on ${wallet.label} ${view.lane.moveId ? "from your own move between chains" : "while a move between chains is under way"}; not counted as a deposit`,
        { depositId: d.id, walletId: wallet.id, chain: d.chain, txHash: d.txHash },
      );
      return;
    }
    if (view.tooOld) {
      const hours = Math.round(this.store.getSettings().maxDepositAgeSec / 360) / 10;
      this.bus.log(
        "warn",
        "deposit.too_old",
        `${amount} on ${wallet.label} was first seen more than ${hours} h after it arrived, so it is not invested by itself: use 'Use wallet balance' to invest it`,
        { depositId: d.id, walletId: wallet.id, chain: d.chain, txHash: d.txHash },
      );
      return;
    }
    this.bus.log(
      "info",
      "deposit",
      `${d.simulated ? "Simulated deposit" : "Deposit"} on ${wallet.label}: ${amount}${usd !== null ? ` (~$${usd.toFixed(2)})` : ""}`,
      {
        depositId: d.id,
        walletId: wallet.id,
        chain: d.chain,
        txHash: d.txHash,
        status: d.status,
      },
    );
  }
}
