import { CASH, CHAINS, itemChain, LIQUIDITY_LADDER_USD, normalizeAsset, type ChainKey, type Tradability } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { isUsMarketOpen } from "./market-hours.ts";
import { lastTradability, NotInCatalogError } from "./tradability.ts";

/**
 * Liquidity is measured by itself: a queue of tokens whose executable quotes (assessTradability) are taken at the ladder's sizes,
 * one token at a time, so the panel can show a profile without anyone starting an assessment (docs/ASSET_PLACEMENT.md, "Liquidity
 * profile"). Quotes share the venue's rate limit with real buys (keyless Jupiter: one request per 2 s, a stock token costs 12 to 24
 * of them at five sizes), so the queue is the polite party:
 *
 * - it starts nothing while a buy is due, and waits GAP_MS after each token (the venue is then free at least a third of the time);
 * - a venue that fails (429, outage) pauses the whole queue, 30 s doubling to 10 min, and a token that fails three times is dropped
 *   (the next look queues it again);
 * - a token measured less than FRESH_MS ago is never measured again; tokenized stocks wait in the queue for the US session
 *   instead of producing MARKET_CLOSED noise;
 * - what a person looks at goes before the background refresh of the baskets (every 12 h, only the baskets of enabled strategies).
 * In memory only: a restart loses the queue, and the baskets' refresh refills it.
 */

export const FRESH_MS = 6 * 3_600_000;
export const BASKETS_EVERY_MS = 12 * 3_600_000;
/** After each measured token. */
export const GAP_MS = 15_000;
/** Checking again: nothing queued, or only stocks waiting for the session. */
export const IDLE_MS = 5_000;
/** A buy is due: look again soon (the same step as tradability.ts' own yield). */
export const YIELD_MS = 3_000;
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 3;
/** A read key can queue tokens: the queue stays this short (the rest isn't queued, and shows as not queued). */
export const MAX_QUEUE = 200;
/** Buy sizes kept per queued token besides the ladder: the latest asks win (a token is measured at most at ladder + this many). */
export const MAX_OWN_SIZES = 3;
/** A market refresh (pools, volume) is read along with a measurement when the stored one is older than this. */
const MARKET_FRESH_MS = FRESH_MS;

export type EnqueueResult =
  /** Added to the queue. */
  | "queued"
  /** Already in the queue (or being measured now). */
  | "waiting"
  /** Measured less than FRESH_MS ago, at a size covering the asked buy. */
  | "fresh"
  /** Not measurable here: the simulator, a chain that is off, a token outside the catalog, a full queue. */
  | "skipped";

export interface LiquidityWatchDeps {
  store: Store;
  chainEnabled: (chain: ChainKey) => boolean;
  assess: (i: { chain: ChainKey; token: string; sizesUsd: number[] }) => Promise<Tradability>;
  /** A real buy is due: pending and due now, or being quoted or simulated. */
  buysDue: () => boolean;
  /** Reads pools and volume for a token whose market data is missing or old; its failures are ignored. */
  refreshMarket?: (chain: ChainKey, address: string) => Promise<unknown>;
  now?: () => Date;
  log?: (message: string, data: Record<string, unknown>) => void;
  /** The simulator is measured only when tests drive it. */
  simulator?: boolean;
}

interface Entry {
  chain: ChainKey;
  address: string;
  stock: boolean;
  /** A background refresh: a person's look goes first. */
  background: boolean;
  /** Buy sizes asked for besides the ladder. */
  buyUsd: Set<number>;
  attempts: number;
}

const keyOf = (chain: ChainKey, address: string) => `${chain}:${normalizeAsset(chain, address)}`;

/** Sizes the venue didn't answer (rate limit, outage): not a measurement of the token at those sizes. */
const unanswered = (t: Tradability) => t.sizes.filter((s) => s.status === "PROVIDER_UNAVAILABLE").length;

/** Adds a buy size to a queued token's own sizes, the oldest out past MAX_OWN_SIZES. */
function addSize(sizes: Set<number>, usd: number): void {
  sizes.delete(usd);
  sizes.add(usd);
  for (const old of sizes) {
    if (sizes.size <= MAX_OWN_SIZES) break;
    sizes.delete(old);
  }
}

export class LiquidityWatch {
  private readonly deps: LiquidityWatchDeps;
  private readonly entries = new Map<string, Entry>();
  private failures = 0;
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

  /** Measurements waiting, the one running included. */
  pending(): number {
    return this.entries.size;
  }

  isQueued(chain: ChainKey, address: string): boolean {
    return this.entries.has(keyOf(chain, address));
  }

  /** Queues a measurement unless the token was measured lately. `buyUsd`: a buy of this size is measured too (from $1 up). */
  enqueue(t: { chain: ChainKey; address: string; buyUsd?: number }, opts: { background?: boolean } = {}): EnqueueResult {
    const { chain } = t;
    const address = normalizeAsset(chain, t.address);
    if (chain === "mock" && !this.deps.simulator) return "skipped";
    if (!this.deps.chainEnabled(chain)) return "skipped";
    const token = this.deps.store.getToken(chain, address);
    if (!token) return "skipped";
    const own = t.buyUsd !== undefined && t.buyUsd >= 1 ? Math.round(t.buyUsd * 100) / 100 : null;
    const key = keyOf(chain, address);
    const queued = this.entries.get(key);
    if (queued) {
      if (own !== null) addSize(queued.buyUsd, own);
      if (!opts.background) queued.background = false;
      return "waiting";
    }
    if (this.measuredLately(chain, address, own)) return "fresh";
    if (this.entries.size >= MAX_QUEUE) return "skipped";
    this.entries.set(key, {
      chain,
      address,
      stock: token.assetClass === "stock",
      background: opts.background ?? false,
      buyUsd: new Set(own === null ? [] : [own]),
      attempts: 0,
    });
    return "queued";
  }

  /** The tokens of the baskets of enabled strategies (and their alternatives), each at its share of a typical batch. */
  queueBaskets(): number {
    const { store } = this.deps;
    let queued = 0;
    for (const s of store.listStrategies()) {
      if (!s.enabled) continue;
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
            if (this.enqueue({ chain, address, ...(buyUsd === undefined ? {} : { buyUsd }) }, { background: true }) === "queued") queued++;
          }
        }
      }
    }
    return queued;
  }

  /** Measured less than FRESH_MS ago, and (when a buy size is asked) at a size at least as large: a bigger buy is measured anew. */
  private measuredLately(chain: ChainKey, address: string, buyUsd: number | null = null): boolean {
    const last = lastTradability(this.deps.store, chain, address);
    if (last === null || this.now().getTime() - Date.parse(last.checkedAt) >= FRESH_MS) return false;
    return buyUsd === null || last.sizes.some((s) => s.usd >= buyUsd);
  }

  /** What a person looked at first, then the background; a stock only while the US session runs. */
  private pick(): Entry | null {
    const open = isUsMarketOpen(this.now());
    const ready = [...this.entries.values()].filter((e) => !e.stock || open);
    return ready.find((e) => !e.background) ?? ready[0] ?? null;
  }

  /** One unit of work; returns how long to wait before the next. Public so tests drive it without timers. */
  async step(): Promise<number> {
    const entry = this.pick();
    if (!entry) return IDLE_MS;
    const key = keyOf(entry.chain, entry.address);
    if (this.measuredLately(entry.chain, entry.address, Math.max(0, ...entry.buyUsd) || null)) {
      this.entries.delete(key); // measured meanwhile (by hand, or another look)
      return 0;
    }
    if (this.deps.buysDue()) return YIELD_MS;

    const { store } = this.deps;
    const before = lastTradability(store, entry.chain, entry.address);
    try {
      await this.refreshMarket(entry);
      const sizesUsd = [...new Set([...LIQUIDITY_LADDER_USD, ...entry.buyUsd])].sort((a, b) => a - b);
      const t = await withRpcPriority(3, () => this.deps.assess({ chain: entry.chain, token: entry.address, sizesUsd }));
      const missing = unanswered(t);
      // assessTradability stored it. No answer at all is never kept, and a half answer only on the last try (the sizes the venue
      // skipped then read as not measured, never as no liquidity): until then the last good one is put back and the token retried.
      if (missing > 0 && (missing === t.sizes.length || entry.attempts + 1 < MAX_ATTEMPTS)) {
        const kvKey = `tradability:${entry.chain}:${entry.address}`;
        if (before) store.setKv(kvKey, before);
        else store.db.prepare("DELETE FROM settings WHERE key = ?").run(kvKey);
        throw new Error("the venue answered nothing at any size");
      }
      this.entries.delete(key);
      this.failures = 0;
      return GAP_MS;
    } catch (err) {
      if (err instanceof NotInCatalogError) {
        this.entries.delete(key);
        return 0;
      }
      this.failures++;
      entry.attempts++;
      const message = err instanceof Error ? err.message : String(err);
      if (entry.attempts >= MAX_ATTEMPTS) {
        this.entries.delete(key);
        this.deps.log?.(`Liquidity of ${entry.address} on ${CHAINS[entry.chain].name} was not measured after ${entry.attempts} tries: ${message}`, {
          chain: entry.chain,
          token: entry.address,
        });
      } else {
        // Behind the others: a token that keeps failing doesn't hold the queue.
        this.entries.delete(key);
        this.entries.set(key, entry);
      }
      return Math.min(BACKOFF_BASE_MS * 2 ** (this.failures - 1), BACKOFF_MAX_MS);
    }
  }

  private async refreshMarket(entry: Entry): Promise<void> {
    const refresh = this.deps.refreshMarket;
    if (!refresh) return;
    const m = this.deps.store.getToken(entry.chain, entry.address)?.market;
    // Pools by when they were read: the catalog's price refresh keeps the sums and moves only updatedAt.
    const old = !m || m.poolsUsd === undefined || !m.poolsAt || this.now().getTime() - Date.parse(m.poolsAt) > MARKET_FRESH_MS;
    if (old) await refresh(entry.chain, entry.address).catch(() => undefined);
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
