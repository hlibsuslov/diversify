import { buyCostPct, LIQUIDITY_CAP_MAX_AGE_MS, type ChainKey, type LimitHit, type Strategy, type Tradability } from "@diversify/shared";
import type { ProgramFailure } from "../chains/solana/program-error.ts";
import type { Store } from "../db/store.ts";

/**
 * How a buy the market refused at its swap is tried again (docs/adr/0008-execution-and-protection-modes.md): a fresh quote first, then
 * without the venues that just failed, then a smaller slice. Paced by time, not by a count of attempts, and never above the
 * strategy's slippage.
 */

/** Waits between tries: the price that moved is back within seconds or takes minutes, so the first tries are close together. */
const RETRY_DELAYS_MS = [3_000, 15_000, 60_000, 180_000, 300_000];
/** A buy without a strategy (the owner is looking at it) gives up sooner than a strategy's (its `retryMinutes`). */
export const MANUAL_RETRY_MS = 10 * 60_000;
/** From this many refusals in a row on, a smaller slice is tried where the token's measurement allows one. */
const SMALLER_AFTER = 3;
/** How long a venue that failed is left out of the token's quotes. */
export const ROUTE_AVOID_MS = 30 * 60_000;

export const retryDelayMs = (count: number): number => RETRY_DELAYS_MS[Math.min(Math.max(count, 1), RETRY_DELAYS_MS.length) - 1]!;
export const retryWindowMs = (strategy: Pick<Strategy, "retryMinutes"> | null): number => (strategy ? strategy.retryMinutes * 60_000 : MANUAL_RETRY_MS);

export interface RetryStep {
  /** Venues to leave out of the token's next quotes. */
  avoid: string[];
  smaller: boolean;
  limitHit: LimitHit | null;
}

/**
 * What the next try changes after the `count`th refusal in a row. A venue that failed by itself is left out at once (only it, when it is
 * known); a price that moved gets one fresh quote on the same route first, since the best route is usually still the best one.
 */
export function nextStep(failure: Pick<ProgramFailure, "kind" | "venue">, count: number, routeVenues: readonly string[], slippageBps: number): RetryStep {
  const all = [...routeVenues];
  return {
    avoid: failure.kind === "route" ? (failure.venue ? [failure.venue] : all) : count >= 2 ? all : [],
    smaller: count >= SMALLER_AFTER,
    limitHit: failure.kind === "slippage" ? { kind: "slippage", measured: null, limit: slippageBps / 100, unit: "pct" } : null,
  };
}

const avoidKey = (chain: ChainKey, asset: string) => `route-avoid:${chain}:${asset}`;

/** The venues left out of the token's quotes now. */
export function avoidedVenues(store: Store, chain: ChainKey, asset: string, now = Date.now()): string[] {
  const until = store.getKv<Record<string, number>>(avoidKey(chain, asset)) ?? {};
  return Object.keys(until).filter((v) => until[v]! > now);
}

export function avoidVenues(store: Store, chain: ChainKey, asset: string, venues: readonly string[], now = Date.now()): void {
  if (venues.length === 0) return;
  const kept = store.getKv<Record<string, number>>(avoidKey(chain, asset)) ?? {};
  const next = Object.fromEntries(Object.entries(kept).filter(([, until]) => until > now));
  for (const v of venues) next[v] = now + ROUTE_AVOID_MS;
  store.setKv(avoidKey(chain, asset), next);
}

/**
 * The largest measured size below the buy that fills within `limitPct`, by a measurement at most a day old (ADR 0004's conditions, asked
 * after the live market refused the whole buy although the measurement did not foresee it); null: nothing smaller is proven.
 */
export function smallerSliceUsd(t: Tradability | null, buyUsd: number, limitPct: number, now = Date.now()): number | null {
  if (!t || now - Date.parse(t.checkedAt) > LIQUIDITY_CAP_MAX_AGE_MS) return null;
  const passing = t.sizes.filter((s) => {
    if (s.usd >= buyUsd || (s.status !== "TRADABLE" && s.status !== "TRADABLE_WITH_LIMITS")) return false;
    const cost = buyCostPct(s);
    return cost !== null && cost <= limitPct;
  });
  return passing.length > 0 ? Math.max(...passing.map((s) => s.usd)) : null;
}
