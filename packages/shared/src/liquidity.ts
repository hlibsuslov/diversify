import { z } from "zod";
import { MAX_BASKET_ITEMS } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { isUsMarketOpen } from "./market-hours.ts";
import { buyCostPct, DEFAULT_PLACEMENT_RULES, isMarketMakerVenue, MeasureWait, provesFailure, sizeFails } from "./placement.ts";
import { softLimitPct } from "./soft-limit.ts";
import { NO_FILL_STATUSES, quotedBothWays, type Tradability } from "./tradability.ts";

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
  /** One way, % (the larger of half the round trip and the buy's impact); null when that size didn't fill or wasn't measured. */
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
   * The largest measured size, from the buy upward, up to which every measured size costs at most COMFORT_COST_PCT; null when
   * the size covering the buy doesn't. Never extrapolated: "tested up to" says how far it was measured.
   */
  comfortableUsd: z.number().nullable(),
  /** The same at the placement limit (maxOneWayCostPct, with this buy's small change). */
  limitUsd: z.number().nullable(),
  /** That limit, %. */
  limitPct: z.number(),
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
  /** A tokenized stock: whether the US regular session was open when it was measured (DEX quotes run at any hour: ADR 0007). */
  session: z.enum(["open", "closed"]).nullable().optional(),
});
export type LiquidityProfile = z.infer<typeof LiquidityProfile>;

export interface LiquidityProfileOptions {
  now: string;
  /** One buy, USD; default 100. */
  buyUsd?: number;
  maxOneWayCostPct?: number;
  maxAgeHours?: number;
  market?: { poolsUsd: number | null; volume24hUsd: number | null } | null;
  /** A tokenized stock: the profile says whether its session was open when measured. */
  stock?: boolean;
}

/** One measured size as a profile's step. */
export const liquidityStep = (s: Tradability["sizes"][number]): LiquidityStep => ({
  usd: s.usd,
  costPct: quotedBothWays(s) ? buyCostPct(s) : null,
  status: s.status,
});

const stepFails = (s: LiquidityStep, limitPct: number) => (s.costPct === null ? NO_FILL_STATUSES.has(s.status) : s.costPct > limitPct);
/** The measured size just below the buy already fails: so does the buy. */
function smallerStepFails(steps: readonly LiquidityStep[], buyUsd: number, limitPct: number): boolean {
  const below = steps.filter((s) => s.usd < buyUsd).at(-1);
  return below !== undefined && stepFails(below, limitPct);
}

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
  const limitPct = opts.maxOneWayCostPct ?? 1.5;
  const limit = softLimitPct(limitPct, buyUsd);
  const maxAge = (opts.maxAgeHours ?? 24) * 3_600_000;
  const base = {
    chain,
    token,
    buyUsd,
    limitPct,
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
  const steps: LiquidityStep[] = sizes.map(liquidityStep);
  const stale = Date.parse(opts.now) - Date.parse(t.checkedAt) > maxAge;
  // Capacity counts from the buy upward: a size below the buy (a $1 quote eaten by fixed costs) says nothing about it.
  const start = steps.findIndex((x) => x.usd >= buyUsd);
  const fromBuy = start === -1 ? [] : steps.slice(start);
  const comfortableUsd = capacity(fromBuy, COMFORT_COST_PCT);
  const limitUsd = capacity(fromBuy, limit);
  const filled = steps.filter((s) => s.costPct !== null);
  const testedUpToUsd = sizes[sizes.length - 1]?.usd ?? null;
  const marketMaker = sizes.some((s) => quotedBothWays(s) && isMarketMakerVenue(s.buy?.source ?? null));

  // The cost at the buy: the smallest measured size that covers it. Above the largest measured size nothing is claimed.
  const at = steps.find((s) => s.usd >= buyUsd) ?? null;
  // A larger size that doesn't fit says nothing about this buy: it is measured at its own size.
  const unproven = at !== null && stepFails(at, limit) && !provesFailure(at.usd, buyUsd, smallerStepFails(steps, buyUsd, limit));
  const cost = unproven ? null : (at?.costPct ?? null);
  let grade: LiquidityGrade;
  if (stale) grade = "unknown";
  else if (filled.length === 0 && steps.some((s) => s.status === "MARKET_CLOSED")) grade = "closed";
  else if (!at) grade = "unknown";
  // A size that didn't fill is "none" only when the token itself is the reason; a venue that didn't answer is not a measurement.
  else if (unproven) grade = "unknown";
  else if (cost === null) grade = at.status === "MARKET_CLOSED" ? "closed" : NO_FILL_STATUSES.has(at.status) ? "none" : "unknown";
  else if (cost <= DEEP_COST_PCT && comfortableUsd !== null && comfortableUsd >= 10 * buyUsd) grade = "deep";
  else if (cost <= COMFORT_COST_PCT) grade = "ok";
  else if (cost <= limit) grade = "thin";
  else grade = "none";

  const session = opts.stock ? (isUsMarketOpen(new Date(t.checkedAt)) ? ("open" as const) : ("closed" as const)) : null;
  return { ...base, checkedAt: t.checkedAt, stale, steps, comfortableUsd, limitUsd, testedUpToUsd, grade, buyCostPct: cost, marketMaker, session };
}

// ---------- re-measuring (ADR 0007) ----------

/**
 * How long a measurement is kept before it is measured again, by its class at a $100 buy: a deep market moves slowly, a thin one
 * fast. Never past 24 h, so what the placement rules and the ADR 0004 cap read (at most a day old) stays measured.
 */
export const LIQUIDITY_REFRESH_MS = { deep: 24 * 3_600_000, ok: 12 * 3_600_000, thin: 6 * 3_600_000 } as const;

export function liquidityRefreshMs(t: Tradability): number {
  const grade = liquidityProfile(t.chain, t.token, t, { now: t.checkedAt }).grade;
  return grade === "deep" ? LIQUIDITY_REFRESH_MS.deep : grade === "ok" ? LIQUIDITY_REFRESH_MS.ok : LIQUIDITY_REFRESH_MS.thin;
}

/**
 * The measurement says something about a buy of `buyUsd`: a size at least as large fills within the placement limit, the buy's own
 * size was answered, or a smaller size already failed (anything larger does too). A larger size that
 * doesn't fit proves nothing about a smaller buy. `limit`: the most the asker lets the buy cost, one way, %.
 */
export function measurementCovers(t: Tradability, buyUsd: number, limit: number = DEFAULT_PLACEMENT_RULES.maxOneWayCostPct): boolean {
  const maxPct = softLimitPct(limit, buyUsd);
  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const below = sizes.filter((s) => s.usd < buyUsd).at(-1);
  const smallerFails = below !== undefined && sizeFails(below, maxPct);
  const covering = sizes.find((s) => s.usd >= buyUsd && s.status !== "PROVIDER_UNAVAILABLE");
  if (covering) return !sizeFails(covering, maxPct) || provesFailure(covering.usd, buyUsd, smallerFails);
  const last = sizes.at(-1);
  return last !== undefined && NO_FILL_STATUSES.has(last.status);
}

/**
 * Whether the token's routes other than `venue` fill a buy of `buyUsd` within `limitPct`, one way: true when a size at least as large
 * did, false when the covering size shows that the buy fails too, null when the measurement is missing, over a day old, or says neither.
 * A size only `venue` filled says that the others didn't. The hours of the share market don't matter here: a route was quoted or not.
 */
export function ordinaryRouteFills(t: Tradability | null, buyUsd: number, limitPct: number, venue: string, now: string): boolean | null {
  if (!t || Date.parse(now) - Date.parse(t.checkedAt) > LIQUIDITY_CAP_MAX_AGE_MS) return null;
  const fills = (s: (typeof t.sizes)[number]): boolean | null => {
    if (s.buy?.source === venue) {
      // A pool the venue only beat (tradability.ts keeps its answer) costs what it pays less than the venue does, for the same money.
      const pool = Math.max(0, ...s.alternatives.map((o) => (o.source !== venue && o.executable ? Number(o.amountOut ?? 0) : 0)));
      const lessPct = pool > 0 ? (1 - pool / Number(s.buy.amountOut)) * 100 : Infinity;
      if (lessPct > limitPct) return false;
      return s.roundTripCostPct === null ? null : (buyCostPct(s) ?? 0) + lessPct <= limitPct;
    }
    const impactPct = s.buy?.priceImpactBps != null ? s.buy.priceImpactBps / 100 : null;
    if (impactPct !== null && impactPct > limitPct) return false;
    // A venue's own impact figure is not proof of a fair price; what comes back out is.
    if (s.buy && s.roundTripCostPct !== null) return (buyCostPct(s) ?? 0) <= limitPct;
    return NO_FILL_STATUSES.has(s.status) ? false : null;
  };
  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const covering = sizes.filter((s) => s.usd >= buyUsd);
  if (covering.some((s) => fills(s) === true)) return true;
  const below = sizes.filter((s) => s.usd < buyUsd).at(-1);
  const smallerFails = below !== undefined && fills(below) === false;
  const at = covering.find((s) => fills(s) !== null);
  if (!at) return smallerFails ? false : null;
  return provesFailure(at.usd, buyUsd, smallerFails) ? false : null;
}

// ---------- buy cap ----------

/** A measurement older than this caps no buy: depth moves, and an old figure would hold a buy back on a guess. */
export const LIQUIDITY_CAP_MAX_AGE_MS = 24 * 3_600_000;

/**
 * The size a buy of `buyUsd` is cut to because the token is too thin for it (docs/adr/0004-thin-tokens-buy-in-slices.md), or null
 * when nothing is cut: the measured size covering the buy costs at most `limitPct` one way, or the measurement is missing, old or
 * doesn't cover the buy and fails nowhere. The cut is the largest smaller measured size that fills within `limitPct`; none: null
 * (the live quote check decides, as without a measurement). Never extrapolated, and it only ever makes a buy smaller.
 */
export function liquidityCapUsd(t: Tradability | null, buyUsd: number, limitPct: number, now: string): number | null {
  if (!t || t.sizes.length === 0 || !(buyUsd > 0)) return null;
  if (Date.parse(now) - Date.parse(t.checkedAt) > LIQUIDITY_CAP_MAX_AGE_MS) return null;
  // A size over the assessment's own impact threshold still carries its cost: the strategy's limit, not that one, decides here.
  const priced = (s: (typeof t.sizes)[number]) => quotedBothWays(s) || s.status === "EXCESSIVE_PRICE_IMPACT";
  const steps = [...t.sizes].sort((a, b) => a.usd - b.usd).map((s) => ({ usd: s.usd, status: s.status, costPct: priced(s) ? buyCostPct(s) : null }));
  const fails = (s: (typeof steps)[number]) => (s.costPct === null ? NO_FILL_STATUSES.has(s.status) : s.costPct > limitPct);
  // The size covering the buy; above the largest measured size, the largest only when it already fails.
  const covering = steps.find((s) => s.usd >= buyUsd) ?? steps.at(-1);
  if (!covering || !fails(covering)) return null;
  const below = Math.min(covering.usd, buyUsd);
  return steps.filter((s) => s.usd < below && s.costPct !== null && s.costPct <= limitPct).at(-1)?.usd ?? null;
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
    // Read at the row's own buy, from the steps: the profile may have been graded at another size.
    const covering = p.steps.find((s) => s.usd >= buyUsd);
    if (!covering || (covering.costPct === null && !NO_FILL_STATUSES.has(covering.status))) {
      out.push({ token: row.token, code: "unmeasured", buyUsd, boundUsd: null });
      continue;
    }
    // The largest smaller size that is comfortable: what one buy could be capped at.
    const smaller = p.steps.filter((s) => s.usd < covering.usd && s.costPct !== null && s.costPct <= COMFORT_COST_PCT).at(-1)?.usd ?? null;
    const limitPct = softLimitPct(p.limitPct, buyUsd);
    if (covering.costPct === null || covering.costPct > limitPct) {
      if (!provesFailure(covering.usd, buyUsd, smallerStepFails(p.steps, buyUsd, limitPct))) {
        out.push({ token: row.token, code: "unmeasured", buyUsd, boundUsd: null });
        continue;
      }
      out.push({ token: row.token, code: "above_limit", buyUsd, boundUsd: smaller });
    } else if (covering.costPct > COMFORT_COST_PCT) out.push({ token: row.token, code: "above_comfortable", buyUsd, boundUsd: smaller });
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
      .max(MAX_BASKET_ITEMS),
    /** Queue a measurement for tokens never measured or measured too long ago. Default true: looking is enough to measure. */
    check: z.boolean().default(true),
  })
  .describe(`Liquidity profiles of up to ${MAX_BASKET_ITEMS} tokens; unmeasured ones are queued for a measurement. Reads quotes only.`);
export type LiquidityRequest = z.input<typeof LiquidityRequest>;

export const LiquidityAnswer = z.object({
  profiles: z.array(
    LiquidityProfile.extend({
      queued: z.boolean(),
      /** Its place in the measuring queue (1 is next); null when it doesn't wait. */
      position: z.number().int().nullable().optional(),
      wait: MeasureWait.nullable().default(null),
    }),
  ),
  /** Asked about, and not in the catalog: they have no profile here. */
  unknown: z.array(z.object({ chain: ChainKey, address: z.string() })).optional(),
  /** Measurements waiting in the queue, all tokens. */
  pending: z.number().int(),
});
export type LiquidityAnswer = z.infer<typeof LiquidityAnswer>;
