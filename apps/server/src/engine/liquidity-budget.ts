import { CHAINS, type ChainKey } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/**
 * What the liquidity measurer may spend of each quote provider (docs/adr/0007-liquidity-measurement-budget.md). Real buys share
 * these providers, so the measurer takes a fixed share of each one's rate and a cap per day, and waits for the rest:
 *
 * - Jupiter without a key answers 0.5 requests a second (30 a minute; `JUPITER_MIN_INTERVAL_MS`, shared/buy-timing.ts): the measurer
 *   takes 30% of it, 9 a minute. With `DIVERSIFY_JUPITER_API_KEY` (free tier: 1 a second) the same 30% is 18 a minute.
 * - Uniswap's Trading API and KyberSwap: at most 20 requests a minute each. One EVM quote asks each of them at most once, so one
 *   pace for both keeps each under it. CoW Protocol is asked once per size, by the read-only quote alone: a third of the pace at most,
 *   400 an hour of the 1,000 its answers' headers allow (2026-12-28).
 *
 * The pace is spent after a measurement, by what it cost: the next one on that provider waits until the average stays within it.
 * Persisted (settings KV), so a restart doesn't hand out a fresh day.
 */

export type MeasureProvider = "jupiter" | "evm";

export const MEASURE_BUDGET = {
  jupiter: { keyless: { perMin: 9, perDay: 4_000 }, keyed: { perMin: 18, perDay: 12_000 } },
  evm: { perMin: 20, perDay: 5_000 },
} as const;

/** The provider a chain's quotes spend; null where nothing outside is asked (the simulator). */
export function providerOf(chain: ChainKey): MeasureProvider | null {
  if (chain === "mock") return null;
  return CHAINS[chain].kind === "solana" ? "jupiter" : "evm";
}

/**
 * Requests one measurement of `sizes` sizes costs (measured 2026-12-19 with a counting driver, ANALYSIS in ADR 0007): per size a
 * buy, a sale back and one read-only venue quote; a stock adds its stablecoin paths (three quotes). A quote is one request on Solana
 * too: a measurement names no wallet of ours, so the order venue is asked by the read-only quote alone (2026-12-22).
 */
export function measureCost(stock: boolean, sizes: number): number {
  const quotes = stock ? 5 : 2;
  return (quotes + 1) * sizes;
}

/** Requests one quick check costs at most: a buy and the way back; a token its own venue fills (Ondo on Solana) is asked for both there too. */
export const quickCost = (ownVenue: boolean): number => (ownVenue ? 4 : 2);

/**
 * How much of a day looks and catalog pages may see spent before they wait for the next one. The rest is for the baskets of strategies
 * and tokens about to be bought: one reader of the catalog used up a whole day, and a buy's token then waited 19.6 hours (2026-12-22).
 * What is kept is 2,000 EVM requests: ten thin stocks, measured four times a day at four sizes each, take 960.
 */
export const LOOKED_SHARE = 0.6;

/**
 * How far ahead of the pace a person's check may start: they wait for the answer, the background measurements behind them don't. It still
 * spends the pace, so what comes after waits the longer and the average holds. Ten minutes is 90 keyless requests: about 45 quick checks.
 */
export const CLICK_AHEAD_MS = 10 * 60_000;
/** The same for a check an API key asks for: the rest of the ten minutes is left to the owner's clicks. */
export const KEY_AHEAD_MS = CLICK_AHEAD_MS / 2;

interface Ledger {
  /** UTC day ("2026-12-19") the counts are for. */
  day: string;
  used: Partial<Record<MeasureProvider, number>>;
  /** Epoch ms before which the provider's pace is spent. */
  freeAt: Partial<Record<MeasureProvider, number>>;
  /** The same without the checks people ask for: the pace of baskets and of tokens about to be bought, which no click may hold up. */
  queueFreeAt?: Partial<Record<MeasureProvider, number>>;
}

const KEY = "liquidity-budget";
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextDay = (ms: number) => Date.parse(`${dayOf(ms)}T00:00:00Z`) + 86_400_000;

export class MeasureBudget {
  private readonly store: Store;
  private readonly jupiterKeyed: () => boolean;

  constructor(store: Store, opts: { jupiterKeyed: () => boolean }) {
    this.store = store;
    this.jupiterKeyed = opts.jupiterKeyed;
  }

  private limits(provider: MeasureProvider): { perMin: number; perDay: number } {
    return provider === "jupiter" ? MEASURE_BUDGET.jupiter[this.jupiterKeyed() ? "keyed" : "keyless"] : MEASURE_BUDGET.evm;
  }

  private ledger(now: number): Ledger {
    const saved = this.store.getKv<Ledger>(KEY);
    // A new day starts the counts again; the pace carries over (it is minutes, not a day's worth).
    if (!saved) return { day: dayOf(now), used: {}, freeAt: {} };
    return saved.day === dayOf(now) ? saved : { ...saved, day: dayOf(now), used: {} };
  }

  usedToday(provider: MeasureProvider, now: number): number {
    return this.ledger(now).used[provider] ?? 0;
  }

  /** When the day's share for a measurement costing `cost` opens again; null while there is some left. */
  spentUntil(provider: MeasureProvider, cost: number, now: number, opts: { looked?: boolean } = {}): number | null {
    const share = this.limits(provider).perDay * (opts.looked ? LOOKED_SHARE : 1);
    return (this.ledger(now).used[provider] ?? 0) + cost > share ? nextDay(now) : null;
  }

  /**
   * How long before a measurement costing `cost` requests may start on `provider`; 0: now. `ownPace`: behind the queue's own measurements
   * only. The average still holds: a click waits for all that was spent, so clicks give way when the queue has much to do.
   */
  waitMs(provider: MeasureProvider, cost: number, now: number, opts: { looked?: boolean; aheadMs?: number; ownPace?: boolean } = {}): number {
    const spent = this.spentUntil(provider, cost, now, opts);
    if (spent !== null) return spent - now;
    const l = this.ledger(now);
    const freeAt = (opts.ownPace ? l.queueFreeAt?.[provider] : undefined) ?? l.freeAt[provider] ?? 0;
    return Math.max(0, freeAt - (opts.aheadMs ?? 0) - now);
  }

  /** A measurement on `provider` spent `cost` requests; `click`: a check a person or a key asked for. */
  spend(provider: MeasureProvider, cost: number, now: number, opts: { click?: boolean } = {}): void {
    if (cost <= 0) return;
    const l = this.ledger(now);
    l.used[provider] = (l.used[provider] ?? 0) + cost;
    const ms = (cost / this.limits(provider).perMin) * 60_000;
    const queue = l.queueFreeAt?.[provider] ?? l.freeAt[provider] ?? 0;
    l.queueFreeAt = { ...l.queueFreeAt, [provider]: opts.click ? queue : Math.max(queue, now) + ms };
    l.freeAt[provider] = Math.max(l.freeAt[provider] ?? 0, now) + ms;
    this.store.setKv(KEY, l);
  }
}
