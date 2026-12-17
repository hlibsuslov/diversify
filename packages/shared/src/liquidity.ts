import { z } from "zod";
import { ChainKey } from "./chains.ts";
import { buyCostPct, isMarketMakerVenue } from "./placement.ts";
import type { Tradability } from "./tradability.ts";

/**
 * A token's liquidity in one look: what a buy costs at a few sizes, up to which size it stays comfortable, and one grade. Built
 * from executable quotes (get_tradability: buy, then sell straight back), never from pool size or volume: those are shown, never
 * graded (docs/ASSET_PLACEMENT.md, "Liquidity profile"; the measurements behind each threshold are there).
 */

/** The sizes a profile is measured at, USD: the ladder CMC-style liquidity scores use, cut to what a DCA buy can be. */
export const LIQUIDITY_LADDER_USD = [10, 100, 1_000, 10_000] as const;

/**
 * "Comfortable": one-way cost at most this, %. Average cost is about half the marginal move, so 0.5% ≈ the size that moves the
 * price 1%: the ±1% depth Kaiko prefers over the more gamed ±2%.
 */
export const COMFORT_COST_PCT = 0.5;
/** "Deep": at most this at the buy size (twice a 0.05% pool's fee plus spread), and comfortable to ten times it. */
export const DEEP_COST_PCT = 0.3;

export const LiquidityGrade = z.enum(["deep", "ok", "thin", "none", "closed", "unknown"]);
export type LiquidityGrade = z.infer<typeof LiquidityGrade>;

export const LiquidityStep = z.object({
  usd: z.number(),
  /** One way, % (the larger of half the round trip and the buy's impact); null when that size didn't fill. */
  costPct: z.number().nullable(),
  status: z.string(),
});
export type LiquidityStep = z.infer<typeof LiquidityStep>;

export const LiquidityProfile = z.object({
  chain: ChainKey,
  token: z.string(),
  checkedAt: z.string().nullable(),
  /** Older than the placement rules accept: shown muted, never graded. */
  stale: z.boolean(),
  steps: z.array(LiquidityStep),
  /**
   * The largest measured size up to which every measured size costs at most COMFORT_COST_PCT; null when even the smallest
   * doesn't. Never extrapolated: "tested up to" says how far it was measured.
   */
  comfortableUsd: z.number().nullable(),
  /** The same at the placement limit (maxOneWayCostPct). */
  limitUsd: z.number().nullable(),
  testedUpToUsd: z.number().nullable(),
  /** At the buy size asked about (or $100). */
  grade: LiquidityGrade,
  buyUsd: z.number(),
  buyCostPct: z.number().nullable(),
  /** A market maker (RFQ) filled at some size: firm quotes, but with last look, and often only in market hours. */
  marketMaker: z.boolean(),
  /** Shown for context, never graded. */
  poolsUsd: z.number().nullable(),
  volume24hUsd: z.number().nullable(),
});
export type LiquidityProfile = z.infer<typeof LiquidityProfile>;

export interface LiquidityProfileOptions {
  now: string;
  /** One buy, USD; default 100. */
  buyUsd?: number;
  maxOneWayCostPct?: number;
  maxAgeHours?: number;
  market?: { poolsUsd: number | null; volume24hUsd: number | null } | null;
}

const FILLS = new Set(["TRADABLE", "TRADABLE_WITH_LIMITS"]);

/** The largest measured size up to which every size from the smallest costs at most `limitPct`; a gap ends it. */
function capacity(steps: LiquidityStep[], limitPct: number): number | null {
  let ok: number | null = null;
  for (const s of steps) {
    if (s.costPct === null || s.costPct > limitPct) break;
    ok = s.usd;
  }
  return ok;
}

export function liquidityProfile(chain: ChainKey, token: string, t: Tradability | null, opts: LiquidityProfileOptions): LiquidityProfile {
  const buyUsd = opts.buyUsd ?? 100;
  const limit = opts.maxOneWayCostPct ?? 1.5;
  const maxAge = (opts.maxAgeHours ?? 24) * 3_600_000;
  const base = {
    chain,
    token,
    buyUsd,
    poolsUsd: opts.market?.poolsUsd ?? null,
    volume24hUsd: opts.market?.volume24hUsd ?? null,
  };
  if (!t || t.sizes.length === 0)
    return {
      ...base,
      checkedAt: null,
      stale: false,
      steps: [],
      comfortableUsd: null,
      limitUsd: null,
      testedUpToUsd: null,
      grade: "unknown",
      buyCostPct: null,
      marketMaker: false,
    };

  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const steps: LiquidityStep[] = sizes.map((s) => ({ usd: s.usd, costPct: FILLS.has(s.status) ? buyCostPct(s) : null, status: s.status }));
  const stale = Date.parse(opts.now) - Date.parse(t.checkedAt) > maxAge;
  const comfortableUsd = capacity(steps, COMFORT_COST_PCT);
  const limitUsd = capacity(steps, limit);
  const filled = steps.filter((s) => s.costPct !== null);
  const testedUpToUsd = sizes[sizes.length - 1]?.usd ?? null;
  const marketMaker = sizes.some((s) => FILLS.has(s.status) && isMarketMakerVenue(s.buy?.source ?? null));

  // The cost at the buy: the smallest measured size that covers it. Above the largest measured size nothing is claimed.
  const at = steps.find((s) => s.usd >= buyUsd) ?? null;
  const cost = at?.costPct ?? null;
  let grade: LiquidityGrade;
  if (stale) grade = "unknown";
  else if (filled.length === 0 && steps.some((s) => s.status === "MARKET_CLOSED")) grade = "closed";
  else if (!at) grade = "unknown";
  else if (cost === null) grade = at.status === "MARKET_CLOSED" ? "closed" : "none";
  else if (cost <= DEEP_COST_PCT && comfortableUsd !== null && comfortableUsd >= 10 * buyUsd) grade = "deep";
  else if (cost <= COMFORT_COST_PCT) grade = "ok";
  else if (cost <= limit) grade = "thin";
  else grade = "none";

  return { ...base, checkedAt: t.checkedAt, stale, steps, comfortableUsd, limitUsd, testedUpToUsd, grade, buyCostPct: cost, marketMaker };
}

// ---------- basket advice ----------

export const LiquidityAdviceCode = z.enum([
  /** One buy is bigger than the comfortable size: buy more often in smaller amounts, cap one buy, or add another issuer. */
  "above_comfortable",
  /** One buy costs more than the placement limit, or doesn't fill: this token can't take this weight at this batch. */
  "above_limit",
  /** One buy is too small for the chain's network fee within the fee limit: buy less often in larger amounts. */
  "below_fee_minimum",
  /** Not measured, or the measurement is old. */
  "unmeasured",
]);
export type LiquidityAdviceCode = z.infer<typeof LiquidityAdviceCode>;

export interface LiquidityAdvice {
  token: string;
  code: LiquidityAdviceCode;
  buyUsd: number;
  /** above_comfortable: the comfortable size; below_fee_minimum: the smallest buy within the fee limit. */
  boundUsd: number | null;
}

/**
 * One line per basket row at most. `batchUsd`: a typical batch of the strategy; `minBuyUsd`: the smallest buy whose network fee
 * fits the strategy's fee limit on the row's chain. The advice never changes a weight: weights add up to 100%, and where the freed
 * share goes is the owner's choice.
 */
export function basketLiquidityAdvice(
  rows: readonly { token: string; weightBps: number }[],
  profiles: ReadonlyMap<string, LiquidityProfile>,
  batchUsd: number,
  minBuyUsd: (token: string) => number | null,
): LiquidityAdvice[] {
  const out: LiquidityAdvice[] = [];
  for (const row of rows) {
    const buyUsd = Math.round(((batchUsd * row.weightBps) / 10_000) * 100) / 100;
    if (buyUsd <= 0) continue;
    const min = minBuyUsd(row.token);
    if (min !== null && buyUsd < min) {
      out.push({ token: row.token, code: "below_fee_minimum", buyUsd, boundUsd: Math.ceil(min) });
      continue;
    }
    const p = profiles.get(row.token);
    if (!p || p.stale || p.steps.length === 0) {
      out.push({ token: row.token, code: "unmeasured", buyUsd, boundUsd: null });
      continue;
    }
    // The smallest measured size that covers the buy: within the limit only if every size up to it is (a gap ends capacity).
    const covering = p.steps.find((s) => s.usd >= buyUsd);
    if (covering && (p.limitUsd === null || p.limitUsd < covering.usd)) {
      out.push({ token: row.token, code: "above_limit", buyUsd, boundUsd: p.limitUsd });
      continue;
    }
    if (p.comfortableUsd === null || p.comfortableUsd < buyUsd) out.push({ token: row.token, code: "above_comfortable", buyUsd, boundUsd: p.comfortableUsd });
  }
  return out;
}

// ---------- API ----------

export const LiquidityRequest = z
  .strictObject({
    tokens: z
      .array(
        z.strictObject({
          chain: ChainKey,
          address: z.string().min(20).max(100),
          /** One buy of this token, USD (its weight times a typical batch); the grade is at this size. Default 100. */
          buyUsd: z.number().positive().max(1_000_000).optional(),
        }),
      )
      .min(1)
      .max(40),
    /** Queue a measurement for tokens never measured or measured too long ago. Default true: looking is enough to measure. */
    check: z.boolean().default(true),
  })
  .describe("Liquidity profiles of up to 40 tokens; unmeasured ones are queued for a measurement. Reads quotes only.");
export type LiquidityRequest = z.input<typeof LiquidityRequest>;

export const LiquidityAnswer = z.object({
  profiles: z.array(LiquidityProfile.extend({ queued: z.boolean() })),
  /** Measurements waiting in the queue, all tokens. */
  pending: z.number().int(),
});
export type LiquidityAnswer = z.infer<typeof LiquidityAnswer>;
