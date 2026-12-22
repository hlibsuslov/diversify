import {
  CASH,
  CHAINS,
  itemChain,
  LIQUIDITY_CAP_MAX_AGE_MS,
  LIQUIDITY_LADDER_USD,
  liquidityRefreshMs,
  measurementCovers,
  NO_FILL_STATUSES,
  quotedBothWays,
  normalizeAsset,
  ownSizeUsd,
  type ChainKey,
  type MeasureWait,
  type Tradability,
} from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { nextRunOf } from "./lanes.ts";
import { measureCost, providerOf, type MeasureBudget } from "./liquidity-budget.ts";
import { isUsMarketOpen } from "./market-hours.ts";
import { lastTradability, NotInCatalogError } from "./tradability.ts";

/**
 * Liquidity is measured by itself: a queue of tokens whose executable quotes (assessTradability) are taken at the ladder's sizes,
 * one token at a time, so the panel can show a profile without anyone starting an assessment (docs/ASSET_PLACEMENT.md, "Liquidity
 * profile"; the budget, classes and priorities: docs/adr/0007-liquidity-measurement-budget.md).
 *
 * - The queue is a table (liquidity_due): it survives a restart. Priorities: 0, a token about to be bought; 1, the baskets of
 *   enabled strategies; 2, what a person looks at, at most MAX_LOOKED at once (the newest look wins). Never a sweep of the catalog.
 * - A token is measured again only once its last measurement is older than its class allows (deep 24 h, ok 12 h, thin 6 h), or
 *   doesn't cover the buy asked about; one about to be bought, once it is older than P0_MAX_AGE_MS. Stocks are measured at any hour
 *   (DEX venues quote them around the clock); one measured outside the US session is measured again while the session runs.
 * - The ladder stops at the first size that doesn't fill. A size the venue didn't answer is retried alone, the answered ones kept;
 *   after MAX_ATTEMPTS tries the token cools down (1 h, doubling to 24 h), and a look doesn't bring it back sooner.
 * - Each provider's share is budgeted (liquidity-budget.ts); nothing starts while a buy is due, and the queue waits GAP_MS after
 *   each token. A venue that fails pauses the whole queue, 30 s doubling to 10 min.
 */

/** The thin class: kept for the callers that read "measured lately" without a profile at hand. */
export const FRESH_MS = 6 * 3_600_000;
/** How often the baskets of enabled strategies are looked over: only tokens due by their class are queued. */
export const BASKETS_EVERY_MS = 3_600_000;
/** A strategy whose next scheduled batch is this close puts its tokens first. */
export const P0_LEAD_MS = 2 * 3_600_000;
/** A token about to be bought is measured again past this age, so the ADR 0004 cap (a day at most) still has a measurement. */
export const P0_MAX_AGE_MS = 20 * 3_600_000;
/** After each measured token. */
export const GAP_MS = 15_000;
/** Checking again: nothing ready. */
export const IDLE_MS = 5_000;
/** A buy is due: look again soon (the same step as tradability.ts' own yield). */
export const YIELD_MS = 3_000;
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 3;
export const COOLDOWN_BASE_MS = 3_600_000;
export const COOLDOWN_MAX_MS = 24 * 3_600_000;
/** A read key can queue tokens: the queue stays this short (the rest isn't queued, and shows as not queued). */
export const MAX_QUEUE = 200;
/** Tokens cooling down keep their row (or a look would bring them back at once), but at most this many: the rest is for the living. */
export const MAX_COOLING = MAX_QUEUE / 2;
/** What a person looks at, queued at once: a basket of 30 rows doesn't hold the queue for half an hour. */
export const MAX_LOOKED = 10;
/** Placement measures its best options this many at a time (ADR 0007): the next ones once these are measured. */
export const MEASURED_PER_PLACEMENT = 2;
/** Buy sizes kept per queued token besides the ladder: the latest asks win (a token is measured at most at ladder + this many). */
export const MAX_OWN_SIZES = 3;
/** A market refresh (pools, volume) is read along with a measurement when the stored one is older than this. */
const MARKET_FRESH_MS = FRESH_MS;

export type Priority = 0 | 1 | 2;
export const PRIORITY = { buySoon: 0, basket: 1, looked: 2 } as const satisfies Record<string, Priority>;

export type EnqueueResult =
  /** Added to the queue. */
  | "queued"
  /** Already in the queue (or being measured now, or cooling down after failures). */
  | "waiting"
  /** Measured lately enough for its class, at a size covering the asked buy. */
  | "fresh"
  /** Not measurable here: the simulator, a chain that is off, a token outside the catalog, a full queue, too many looked at. */
  | "skipped";

export interface LiquidityWatchDeps {
  store: Store;
  chainEnabled: (chain: ChainKey) => boolean;
  assess: (i: { chain: ChainKey; token: string; sizesUsd: number[]; stopAfterNoFill: boolean }) => Promise<Tradability>;
  /** A real buy is due: pending and due now, or being quoted or simulated. */
  buysDue: () => boolean;
  /** Each provider's share for measuring; none: unbudgeted (tests, the simulator). */
  budget?: MeasureBudget;
  /** Reads pools and volume for a token whose market data is missing or old; its failures are ignored. */
  refreshMarket?: (chain: ChainKey, address: string) => Promise<unknown>;
  now?: () => Date;
  log?: (message: string, data: Record<string, unknown>) => void;
  /** The simulator is measured only when tests drive it. */
  simulator?: boolean;
}

interface Row {
  chain: ChainKey;
  token: string;
  priority: Priority;
  stock: number;
  sizes: string;
  missing: string | null;
  attempts: number;
  cooldowns: number;
  not_before: number;
  cooldown_until: number;
  queued_at: number;
}

const ORDER = "ORDER BY priority, queued_at, rowid";
const unanswered = (s: Tradability["sizes"][number]) => s.status === "PROVIDER_UNAVAILABLE";
/** The venue is shut: it said nothing about the token. */
const shut = (s: Tradability["sizes"][number]) => s.status === "MARKET_CLOSED" && !quotedBothWays(s);
const sizesOf = (row: Row): number[] => JSON.parse(row.sizes) as number[];
const missingOf = (row: Row): number[] | null => (row.missing === null ? null : (JSON.parse(row.missing) as number[]));

/** Adds a buy size to a token's own sizes, the oldest out past MAX_OWN_SIZES. */
function addSize(sizes: number[], usd: number): number[] {
  return [...sizes.filter((s) => s !== usd), usd].slice(-MAX_OWN_SIZES);
}

/**
 * One measurement out of the last one and a new one (ADR 0007, partial profiles). A full measurement keeps from the last one only
 * the sizes it asked about and the venue didn't answer or was shut for, and only when they are less than a day old; a retry of missing sizes keeps
 * everything else of the last one. Sizes past the first one that doesn't fill are dropped (the ladder stops there). Each size keeps
 * when it was quoted; the measurement's own time is the oldest of them. Null when no size is answered at all.
 */
export function mergeMeasurement(prev: Tradability | null, next: Tradability, retry: boolean, now: number): Tradability | null {
  const at = (s: Tradability["sizes"][number], t: Tradability) => s.checkedAt ?? t.checkedAt;
  const bySize = new Map<number, Tradability["sizes"][number]>();
  if (retry && prev) for (const s of prev.sizes) bySize.set(s.usd, { ...s, checkedAt: at(s, prev) });
  for (const s of next.sizes) {
    const old = prev?.sizes.find((p) => p.usd === s.usd);
    const young = old !== undefined && prev !== null && !unanswered(old) && !shut(old) && now - Date.parse(at(old, prev)) < LIQUIDITY_CAP_MAX_AGE_MS;
    if (!unanswered(s) && !(shut(s) && young)) bySize.set(s.usd, { ...s, checkedAt: at(s, next) });
    else if (young && prev) bySize.set(s.usd, { ...old, checkedAt: at(old, prev) });
    else if (!bySize.has(s.usd)) bySize.set(s.usd, { ...s, checkedAt: at(s, next) });
  }
  const sizes = [...bySize.values()].sort((a, b) => a.usd - b.usd);
  const stop = sizes.findIndex((s) => NO_FILL_STATUSES.has(s.status));
  if (stop !== -1) sizes.splice(stop + 1);
  if (!sizes.some((s) => !unanswered(s))) return null;
  const ok = sizes.filter((s) => s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS");
  const oldest = Math.min(...sizes.map((s) => Date.parse(s.checkedAt ?? next.checkedAt)));
  return {
    ...next,
    checkedAt: new Date(oldest).toISOString(),
    sizes,
    maxTradableUsd: ok.length ? Math.max(...ok.map((s) => s.usd)) : null,
    status: sizes[0]?.status ?? "UNKNOWN",
  };
}

export class LiquidityWatch {
  private readonly deps: LiquidityWatchDeps;
  private failures = 0;
  /** The token being measured now: never evicted by a newer look. */
  private running: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  /** Bumped by start(): a loop of an earlier start() that is still awaiting a step ends instead of running beside the new one. */
  private generation = 0;

  constructor(deps: LiquidityWatchDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private get db() {
    return this.deps.store.db;
  }

  private row(chain: ChainKey, token: string): Row | undefined {
    return this.db.prepare("SELECT * FROM liquidity_due WHERE chain = ? AND token = ?").get(chain, token) as Row | undefined;
  }

  private remove(chain: ChainKey, token: string): void {
    this.db.prepare("DELETE FROM liquidity_due WHERE chain = ? AND token = ?").run(chain, token);
  }

  /** Waiting to be measured, the one running included; a token cooling down after failures is not. */
  private waiting(): Row[] {
    return this.db.prepare(`SELECT * FROM liquidity_due WHERE cooldown_until <= ? ${ORDER}`).all(this.now().getTime()) as unknown as Row[];
  }

  /** Measurements waiting, the one running included. */
  pending(): number {
    return this.waiting().length;
  }

  isQueued(chain: ChainKey, address: string): boolean {
    return this.position(chain, address) !== null;
  }

  /** The token's place in the queue (1: next), or null when it doesn't wait. */
  position(chain: ChainKey, address: string): number | null {
    const token = normalizeAsset(chain, address);
    const at = this.waiting().findIndex((r) => r.chain === chain && r.token === token);
    return at === -1 ? null : at + 1;
  }

  /** What keeps the token from being measured, beyond its turn in the queue; null when nothing does. */
  waitOf(chain: ChainKey, address: string): MeasureWait | null {
    const token = normalizeAsset(chain, address);
    const now = this.now().getTime();
    const until = (ms: number) => new Date(ms).toISOString();
    const row = this.row(chain, token);
    if (!row) {
      const full = this.waiting().filter((r) => r.priority === PRIORITY.looked).length >= MAX_LOOKED;
      return full && lastTradability(this.deps.store, chain, token) === null ? { why: "queue_full", until: null } : null;
    }
    if (row.cooldown_until > now) return { why: "cooldown", until: until(row.cooldown_until) };
    const provider = providerOf(chain);
    const spent = provider && this.deps.budget?.spentUntil(provider, this.cost(row), now, { looked: row.priority === PRIORITY.looked });
    if (spent) return { why: "budget", until: until(spent) };
    if (row.not_before > now) return { why: "retry", until: until(row.not_before) };
    return this.deps.buysDue() && this.running !== `${chain}:${token}` ? { why: "buys", until: null } : null;
  }

  /**
   * Queues a measurement unless the token was measured lately enough. `buyUsd`: a buy of this size is measured too (from $1 up);
   * `maxCostPct`: the most the caller lets it cost, which decides whether a larger measured size answers for it.
   */
  enqueue(t: { chain: ChainKey; address: string; buyUsd?: number }, opts: { priority?: Priority; maxCostPct?: number } = {}): EnqueueResult {
    const { chain } = t;
    const priority = opts.priority ?? PRIORITY.looked;
    const address = normalizeAsset(chain, t.address);
    if (chain === "mock" && !this.deps.simulator) return "skipped";
    if (!this.deps.chainEnabled(chain)) return "skipped";
    const token = this.deps.store.getToken(chain, address);
    if (!token) return "skipped";
    const own = t.buyUsd !== undefined && t.buyUsd >= 1 ? ownSizeUsd(t.buyUsd) : null;
    const queued = this.row(chain, address);
    if (queued) {
      // A look neither resets a cooldown nor moves the token forward; a more urgent reason does move it.
      const sizes = own === null ? sizesOf(queued) : addSize(sizesOf(queued), own);
      this.db
        .prepare("UPDATE liquidity_due SET sizes = ?, priority = MIN(priority, ?) WHERE chain = ? AND token = ?")
        .run(JSON.stringify(sizes), priority, chain, address);
      return "waiting";
    }
    const stock = token.assetClass === "stock";
    if (!this.due(chain, address, { priority, stock, own: own === null ? [] : [own], maxCostPct: opts.maxCostPct })) return "fresh";
    const count = (this.db.prepare("SELECT COUNT(*) n FROM liquidity_due").get() as { n: number }).n;
    // A token about to be bought never waits for room: it takes the place of the least urgent one. A basket's takes a look's.
    if (count >= MAX_QUEUE && !this.makeRoom(priority)) return "skipped";
    this.db
      .prepare("INSERT INTO liquidity_due (chain, token, priority, stock, sizes, queued_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(chain, address, priority, stock ? 1 : 0, JSON.stringify(own === null ? [] : [own]), this.now().getTime());
    return "queued";
  }

  /**
   * Drops the least useful row for a token of this priority: a cooling one nearest to its end, else the last of the lowest priority.
   * For a buy a basket's cooling row may go too; otherwise only what is less urgent. False: nothing is.
   */
  private makeRoom(priority: Priority): boolean {
    const cooling = this.cooling().find((r) => priority === PRIORITY.buySoon || r.priority > priority);
    const least = cooling ?? this.waiting().findLast((r) => r.priority > priority && `${r.chain}:${r.token}` !== this.running);
    if (!least) return false;
    this.remove(least.chain, least.token);
    return true;
  }

  /** Tokens cooling down after failures, the one whose cooldown ends first (the least forgotten by dropping it) first. */
  private cooling(): Row[] {
    return this.db.prepare("SELECT * FROM liquidity_due WHERE cooldown_until > ? ORDER BY cooldown_until, rowid").all(this.now().getTime()) as unknown as Row[];
  }

  /**
   * What a person looks at (the panel, MCP): at most MAX_LOOKED new tokens per look, and at most MAX_LOOKED looked-at tokens in the
   * queue, the oldest looks giving way (never one being measured, nor one cooling down: that would bring it back sooner).
   */
  enqueueLook(tokens: readonly { chain: ChainKey; address: string; buyUsd?: number }[]): EnqueueResult[] {
    let added = 0;
    const mine = new Set<string>();
    const results = tokens.map((t) => {
      mine.add(`${t.chain}:${normalizeAsset(t.chain, t.address)}`);
      if (added >= MAX_LOOKED && !this.row(t.chain, normalizeAsset(t.chain, t.address))) return "skipped" as const;
      const r = this.enqueue(t, { priority: PRIORITY.looked });
      if (r === "queued") added++;
      return r;
    });
    const looked = this.waiting().filter((r) => r.priority === PRIORITY.looked);
    let over = looked.length - MAX_LOOKED;
    for (const r of looked) {
      if (over <= 0) break;
      const key = `${r.chain}:${r.token}`;
      if (mine.has(key) || key === this.running) continue;
      this.remove(r.chain, r.token);
      over--;
    }
    return results;
  }

  /** A look that only takes a free place among the MAX_LOOKED: the placement's options, asked for with every weight the owner drags. */
  enqueueSpare(t: { chain: ChainKey; address: string; buyUsd?: number }, opts: { maxCostPct?: number } = {}): EnqueueResult {
    const known = this.row(t.chain, normalizeAsset(t.chain, t.address));
    if (!known && this.waiting().filter((r) => r.priority === PRIORITY.looked).length >= MAX_LOOKED) return "skipped";
    return this.enqueue(t, opts);
  }

  /**
   * The tokens of the baskets of enabled strategies (and their alternatives), each at its share of a typical batch: first those of a
   * strategy whose next scheduled batch is near. `dueOnly`: only those (an on-demand run catches up, it doesn't refresh).
   */
  queueBaskets(opts: { dueOnly?: boolean } = {}): number {
    const { store } = this.deps;
    const now = this.now().getTime();
    let queued = 0;
    for (const s of store.listStrategies()) {
      if (!s.enabled) continue;
      const next = nextRunOf(store, s);
      const priority = next !== null && next.getTime() - now <= P0_LEAD_MS ? PRIORITY.buySoon : PRIORITY.basket;
      if (opts.dueOnly && priority !== PRIORITY.buySoon) continue;
      const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
      const batchUsd = store.averageBatchUsd(s.id, 5);
      for (const id of ids) {
        const basket = store.getBasket(id);
        if (!basket) continue;
        for (const item of basket.items) {
          if (item.token === CASH) continue;
          const buyUsd = batchUsd === null ? undefined : (batchUsd * item.weightBps) / 10_000;
          // A token is measured on its own chain.
          const chain = itemChain(item, basket);
          for (const address of [item.token, ...(item.alternatives ?? [])]) {
            // By the strategy's own limit: the one its buys are cut by (ADR 0004).
            const opts = { priority, maxCostPct: s.maxPriceImpactBps / 100 };
            if (this.enqueue({ chain, address, ...(buyUsd === undefined ? {} : { buyUsd }) }, opts) === "queued") queued++;
          }
        }
      }
    }
    return queued;
  }

  /**
   * Whether the token should be measured: never measured; older than its class allows (one about to be bought: older than
   * P0_MAX_AGE_MS); not covering a buy asked about; or a stock measured outside the US session while the session runs.
   */
  private due(chain: ChainKey, token: string, w: { priority: Priority; stock: boolean; own: number[]; maxCostPct?: number | undefined }): boolean {
    const last = lastTradability(this.deps.store, chain, token);
    if (last === null) return true;
    const now = this.now();
    const age = now.getTime() - Date.parse(last.checkedAt);
    // Outside the session a stock isn't measured again by its class: the night's quotes have no share price to be checked against.
    const byClass = w.stock && !isUsMarketOpen(now) ? LIQUIDITY_CAP_MAX_AGE_MS : liquidityRefreshMs(last);
    const ttl = w.priority === PRIORITY.buySoon ? Math.min(byClass, P0_MAX_AGE_MS) : byClass;
    if (age >= ttl) return true;
    // Every size: a large one that failed covers itself, and says nothing about a smaller one.
    if (w.own.some((usd) => !measurementCovers(last, usd, w.maxCostPct))) return true;
    return w.stock && isUsMarketOpen(now) && !isUsMarketOpen(new Date(last.checkedAt));
  }

  /** The next token to measure: the most urgent that is due, past its backoff, and within its provider's budget. */
  private pick(): { row: Row; wait: number } | { row: null; wait: number } {
    const now = this.now().getTime();
    let wait = IDLE_MS;
    for (const row of this.waiting()) {
      if (row.not_before > now) {
        wait = Math.min(wait, row.not_before - now);
        continue;
      }
      const retry = missingOf(row);
      const last = lastTradability(this.deps.store, row.chain, row.token);
      // A retry of missing sizes is due while its measurement is young; otherwise the whole ladder is.
      const retrying = retry !== null && last !== null && now - Date.parse(last.checkedAt) < liquidityRefreshMs(last);
      // Older than its place in the queue: found due then, by the asker's own limit, and nothing has been measured since.
      const meanwhile = last !== null && Date.parse(last.checkedAt) >= row.queued_at;
      if (!retrying && meanwhile && !this.due(row.chain, row.token, { priority: row.priority, stock: row.stock === 1, own: sizesOf(row) })) {
        this.remove(row.chain, row.token); // measured meanwhile (by hand, or another look)
        continue;
      }
      if (!retrying && retry !== null) this.db.prepare("UPDATE liquidity_due SET missing = NULL WHERE chain = ? AND token = ?").run(row.chain, row.token);
      const fresh = { ...row, missing: retrying ? row.missing : null };
      const provider = providerOf(row.chain);
      const budget = provider && this.deps.budget ? this.deps.budget.waitMs(provider, this.cost(fresh), now, { looked: row.priority === PRIORITY.looked }) : 0;
      if (budget > 0) {
        wait = Math.min(wait, budget);
        continue;
      }
      return { row: fresh, wait: 0 };
    }
    return { row: null, wait };
  }

  private sizesToMeasure(row: Row): number[] {
    return missingOf(row) ?? [...new Set([...LIQUIDITY_LADDER_USD, ...sizesOf(row)])].sort((a, b) => a - b);
  }

  private cost(row: Row, sizes = this.sizesToMeasure(row).length): number {
    return measureCost(row.stock === 1, sizes);
  }

  /** One unit of work; returns how long to wait before the next. Public so tests drive it without timers. */
  async step(): Promise<number> {
    const { row, wait } = this.pick();
    if (!row) return wait;
    if (this.deps.buysDue()) return YIELD_MS;

    const { store } = this.deps;
    const key = `${row.chain}:${row.token}`;
    const kvKey = `tradability:${row.chain}:${row.token}`;
    const before = lastTradability(store, row.chain, row.token);
    const retry = row.missing !== null;
    const provider = providerOf(row.chain);
    const now = () => this.now().getTime();
    this.running = key;
    try {
      await this.refreshMarket(row);
      const sizesUsd = this.sizesToMeasure(row);
      const t = await withRpcPriority(3, () => this.deps.assess({ chain: row.chain, token: row.token, sizesUsd, stopAfterNoFill: true }));
      if (provider) this.deps.budget?.spend(provider, this.cost(row, t.sizes.length), now());
      // assessTradability stored what it got; what is kept is that merged with the last one (answered sizes are never thrown away).
      // A try where the venue answered nothing changes nothing.
      const merged = t.sizes.some((s) => !unanswered(s)) ? mergeMeasurement(before, t, retry, now()) : null;
      if (merged) store.setKv(kvKey, merged);
      else if (before) store.setKv(kvKey, before);
      else store.db.prepare("DELETE FROM settings WHERE key = ?").run(kvKey);
      // Still to measure: what the venue didn't answer this time (a size shown from the last try is not a new answer).
      const kept = new Set((merged ?? t).sizes.map((s) => s.usd));
      const missing = t.sizes.filter((s) => unanswered(s) && kept.has(s.usd)).map((s) => s.usd);
      if (missing.length > 0) {
        this.db.prepare("UPDATE liquidity_due SET missing = ? WHERE chain = ? AND token = ?").run(JSON.stringify(missing), row.chain, row.token);
        throw new Error(`the venue didn't answer at ${missing.map((usd) => `$${usd}`).join(", ")}`);
      }
      this.remove(row.chain, row.token);
      this.failures = 0;
      return GAP_MS;
    } catch (err) {
      if (err instanceof NotInCatalogError) {
        this.remove(row.chain, row.token);
        return 0;
      }
      return this.failed(row, err);
    } finally {
      this.running = null;
    }
  }

  /** A try that left sizes unmeasured: back off, and after MAX_ATTEMPTS cool the token down. Returns the queue's own pause. */
  private failed(row: Row, err: unknown): number {
    this.failures++;
    const pause = Math.min(BACKOFF_BASE_MS * 2 ** (this.failures - 1), BACKOFF_MAX_MS);
    const now = this.now().getTime();
    const attempts = row.attempts + 1;
    if (attempts < MAX_ATTEMPTS) {
      // Behind the others of its priority: a token that keeps failing doesn't hold the queue.
      this.db
        .prepare("UPDATE liquidity_due SET attempts = ?, not_before = ?, queued_at = ? WHERE chain = ? AND token = ?")
        .run(attempts, now + pause, now, row.chain, row.token);
      return pause;
    }
    const cooldown = Math.min(COOLDOWN_BASE_MS * 2 ** row.cooldowns, COOLDOWN_MAX_MS);
    this.db
      .prepare("UPDATE liquidity_due SET attempts = 0, cooldowns = cooldowns + 1, not_before = 0, cooldown_until = ? WHERE chain = ? AND token = ?")
      .run(now + cooldown, row.chain, row.token);
    const cooling = this.cooling();
    for (const r of cooling.slice(0, Math.max(0, cooling.length - MAX_COOLING))) this.remove(r.chain, r.token);
    const message = err instanceof Error ? err.message : String(err);
    this.deps.log?.(
      `Liquidity of ${row.token} on ${CHAINS[row.chain].name} was not measured after ${attempts} tries: ${message}. Next try in ${Math.round(cooldown / 60_000)} min.`,
      { chain: row.chain, token: row.token },
    );
    return pause;
  }

  private async refreshMarket(row: Row): Promise<void> {
    const refresh = this.deps.refreshMarket;
    if (!refresh) return;
    const m = this.deps.store.getToken(row.chain, row.token)?.market;
    // Pools by when they were read: the catalog's price refresh keeps the sums and moves only updatedAt.
    const old = !m || m.poolsUsd === undefined || !m.poolsAt || this.now().getTime() - Date.parse(m.poolsAt) > MARKET_FRESH_MS;
    if (old) await refresh(row.chain, row.token).catch(() => undefined);
  }

  /** Runs the queue until stop(). */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const generation = ++this.generation;
    const loop = async () => {
      this.timer = null;
      let wait = IDLE_MS;
      try {
        wait = await this.step();
      } catch {
        // step() reports its own failures; this is a database closed under it.
      }
      if (this.stopped || generation !== this.generation) return;
      this.timer = setTimeout(() => void loop(), wait);
      this.timer.unref();
    };
    this.timer = setTimeout(() => void loop(), 0);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
