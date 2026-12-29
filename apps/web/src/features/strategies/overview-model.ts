import { CASH, type AssetReadinessState, type SplitPreview, type StrategyReadiness } from "@diversify/shared";
import type { FinancialState } from "@/components/common/financial-status";
import { shortMiddle } from "@/lib/format";

type SplitRow = Pick<SplitPreview["rows"][number], "token" | "symbol" | "nextShareBps">;

/**
 * What the next buy is split into: the tokens it buys, largest share first, and whether the shares are all the same (then "20 assets
 * · 5% each" says it all). Shares within one basis point count as equal: the engine rounds.
 */
export function nextBuyShape<R extends SplitRow>(rows: readonly R[]): { bought: R[]; equalBps: number | null } {
  const bought = rows.filter((r) => r.nextShareBps > 0).sort((a, b) => b.nextShareBps - a.nextShareBps);
  const first = bought[0]?.nextShareBps;
  const last = bought.at(-1)?.nextShareBps;
  // Of the whole batch: with every token kept to its share, the part of the tokens left out stays in the pot.
  const sum = bought.reduce((n, r) => n + r.nextShareBps, 0);
  const equalBps = first !== undefined && last !== undefined && bought.length > 1 && first - last <= 1 ? Math.round(sum / bought.length) : null;
  return { bought, equalBps };
}

/** A row of the next buy by name. The stablecoin share is a word of the panel's, never the basket's internal token id. */
export const nextBuyLabel = (row: Pick<SplitRow, "token" | "symbol">, stablecoins: string): string =>
  row.token === CASH ? stablecoins : (row.symbol ?? shortMiddle(row.token));

/**
 * How each readiness state reads as a status: normal waiting (the pot filling up, the market closed, a later batch) in calm
 * colours; only what the owner may have to look at in amber.
 */
export const READINESS_STATUS: Record<AssetReadinessState, FinancialState> = {
  ready: "ready",
  accumulating: "accumulating",
  awaiting_session: "waiting",
  deferred: "waiting",
  low_liquidity: "attention",
  needs_native: "attention",
  no_reference_price: "attention",
  no_route: "attention",
  infrastructure_error: "attention",
};

/** The order the reasons are listed in: ready first, then normal waiting, then what may need the owner. */
const ORDER: AssetReadinessState[] = [
  "ready",
  "accumulating",
  "awaiting_session",
  "deferred",
  "needs_native",
  "low_liquidity",
  "no_reference_price",
  "no_route",
  "infrastructure_error",
];

/** Every state that has tokens, with how many, ready included, in a fixed order. */
export function readinessGroups(r: Pick<StrategyReadiness, "assets">): { state: AssetReadinessState; count: number }[] {
  const counts = new Map<AssetReadinessState, number>();
  for (const a of r.assets) counts.set(a.state, (counts.get(a.state) ?? 0) + 1);
  return ORDER.filter((s) => counts.has(s)).map((state) => ({ state, count: counts.get(state) ?? 0 }));
}

/**
 * The one status of the whole basket: ready when every token is, otherwise the reason most tokens wait for (attention wins a tie,
 * so a problem is never hidden behind normal waiting).
 */
export function basketStatus(r: Pick<StrategyReadiness, "assets">): AssetReadinessState | null {
  if (r.assets.length === 0) return null;
  const groups = readinessGroups(r).filter((g) => g.state !== "ready");
  if (groups.length === 0) return "ready";
  const rank = (s: AssetReadinessState) => (READINESS_STATUS[s] === "attention" ? 1 : 0);
  return [...groups].sort((a, b) => b.count - a.count || rank(b.state) - rank(a.state))[0]?.state ?? null;
}

/**
 * How full the pot is against the amount it must reach before it is spent, when the strategy has one: the share (capped at 100)
 * and what is still missing. Null without a positive target, so no invented percentage is ever drawn.
 */
export function potProgress(potUsd: number, target: number | null): { pct: number; remaining: number } | null {
  if (target === null || !(target > 0)) return null;
  const pot = Math.max(0, potUsd);
  return { pct: Math.min(100, (pot / target) * 100), remaining: Math.max(0, target - pot) };
}

/** What a strategy is doing now, apart from whether it is switched on: buying, collecting money in the pot, or waiting for a deposit. */
export function strategyActivity(s: {
  enabled: boolean;
  closing: boolean;
  potUsd: number;
  waitingReason: string | null;
}): "paused" | "waiting" | "accumulating" | "active" {
  if (s.closing || !s.enabled) return "paused";
  if (!s.waitingReason) return "active";
  return s.potUsd > 0 ? "accumulating" : "waiting";
}

/** The share each token gets when a basket splits evenly (within one basis point: weights are rounded), otherwise null. */
export function evenWeightBps(weights: readonly number[]): number | null {
  if (weights.length < 2) return null;
  const top = Math.max(...weights);
  const bottom = Math.min(...weights);
  return top - bottom <= 1 ? Math.round(10_000 / weights.length) : null;
}
