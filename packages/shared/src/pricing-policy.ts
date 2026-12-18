import { z } from "zod";
import { firstMinuteWhere, marketPhaseAt, type MarketPhase } from "./market-hours.ts";

/**
 * When a tokenized stock may be bought, and against which price, as one choice of a strategy. Outside the US session a DEX price
 * has no anchor, so each policy says what must exist before a stock buy goes ahead; none of them lets a buy through without a
 * reference share price when the strategy has a premium limit.
 *
 * - STRICT_MARKET_HOURS: only in the regular US session (09:30 to 16:00 New York), with a current reference price.
 * - EXTENDED_HOURS: also pre-market and after-hours (04:00 to 20:00 New York), only with a current extended-hours reference price.
 *   With no extended-hours price source configured it behaves exactly like STRICT_MARKET_HOURS.
 * - ADAPTIVE: the regular session as above; outside it only when two independent current reference prices agree within the premium limit.
 * - TWENTY_FOUR_SEVEN_VERIFIED: any time, but only with a verified current reference price; never without one.
 * - ANY_TIME_DEX: any time, at once. With a current reference price (the regular session, and pre-market and after-hours from a
 *   source that prices them) the premium is checked as usual; without one (night, weekends, holidays) the buy goes ahead at the
 *   DEX price, guarded only by the slippage, the price impact limit and the aggregator check against our own token prices.
 */
export const PRICING_POLICIES = ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED", "ANY_TIME_DEX"] as const;
export const PricingPolicy = z.enum(PRICING_POLICIES);
export type PricingPolicy = z.infer<typeof PricingPolicy>;

/** The older two-field form of the same choice (`stockRules.tradingHours` and `closedMarket`), still read and still written. */
export interface LegacyStockHours {
  tradingHours: "market_hours" | "any";
  closedMarket?: "wait" | "last_close" | undefined;
}

/**
 * The policy an older configuration stands for: stock buys only in the session is STRICT_MARKET_HOURS; any time (waiting for a
 * current price, or checking against the last close) is TWENTY_FOUR_SEVEN_VERIFIED. The last-close fallback stays where it was
 * saved: it is read from `closedMarket`, never offered by a policy.
 */
export function pricingPolicyOf(rules: LegacyStockHours): PricingPolicy {
  return rules.tradingHours === "market_hours" ? "STRICT_MARKET_HOURS" : "TWENTY_FOUR_SEVEN_VERIFIED";
}

/** What a client that only knows `tradingHours` reads next to a policy: the policies that are bound to sessions say "market_hours". */
export const legacyHoursOf = (policy: PricingPolicy): LegacyStockHours["tradingHours"] =>
  policy === "STRICT_MARKET_HOURS" || policy === "EXTENDED_HOURS" ? "market_hours" : "any";

/**
 * The stock rules to store with a policy. A policy that is the one the given rules already stand for keeps them as they are (a
 * strategy saved with the older last-close fallback keeps it when it is saved again); any other policy replaces the old fields.
 */
export function stockRulesWithPolicy<R extends LegacyStockHours>(rules: R, policy: PricingPolicy | undefined): { rules: R; policy: PricingPolicy } {
  const derived = pricingPolicyOf(rules);
  if (policy === undefined || policy === derived) return { rules, policy: derived };
  return { rules: { ...rules, tradingHours: legacyHoursOf(policy), closedMarket: "wait" }, policy };
}

/** Policies that mean nothing without a share price to check: they can't be saved with the premium limit turned off. */
export const needsPremiumLimit = (policy: PricingPolicy): boolean => policy !== "STRICT_MARKET_HOURS" && policy !== "ANY_TIME_DEX";

/**
 * The policy a new strategy starts on when it names none, on every chain: the money that arrives is bought at once, at any hour
 * (the premium is still checked whenever a current share price exists). Saved strategies keep theirs.
 */
export const DEFAULT_PRICING_POLICY: PricingPolicy = "ANY_TIME_DEX";

/** Policies that buy a stock without a reference share price when there is none (at the DEX price). */
export const buysWithoutReference = (policy: PricingPolicy): boolean => policy === "ANY_TIME_DEX";

/**
 * How many configured reference sources price the share in each part of the US day: what decides whether a policy that needs a
 * current share price can buy then. The regular session counts every configured source.
 */
export interface ReferenceCoverage {
  regular: number;
  /** Pre-market and after-hours (04:00 to 09:30 and 16:00 to 20:00 New York). */
  extended: number;
  /** The overnight session (20:00 to 04:00 New York, into a trading day). */
  overnight: number;
}

/** What a stock buy under a policy does in one part of the day: checks the premium against a share price, goes at the DEX price, or waits. */
export type PolicyBuyMode = "reference" | "dex" | "waits";

const phaseCoverage = (phase: MarketPhase, c: ReferenceCoverage): number =>
  phase === "regular" ? c.regular : phase === "pre" || phase === "post" ? c.extended : phase === "overnight" ? c.overnight : 0;

/**
 * What a policy lets a stock buy do in a market phase, from the clock and the sources configured (not from today's quotes: a
 * source can still fail on the day). Mirrors the engine: the time gate (engine/pricing-policy.ts) and what the reference service
 * counts as current (tokens/reference-prices.ts).
 */
export function policyBuyMode(policy: PricingPolicy, phase: MarketPhase, coverage: ReferenceCoverage): PolicyBuyMode {
  const priced = phaseCoverage(phase, coverage);
  switch (policy) {
    case "ANY_TIME_DEX":
      return priced > 0 ? "reference" : "dex";
    case "STRICT_MARKET_HOURS":
      return phase === "regular" ? "reference" : "waits";
    case "EXTENDED_HOURS":
      return phase === "regular" || ((phase === "pre" || phase === "post") && coverage.extended > 0) ? "reference" : "waits";
    case "ADAPTIVE":
      return phase === "regular" || priced >= 2 ? "reference" : "waits";
    case "TWENTY_FOUR_SEVEN_VERIFIED":
      return priced > 0 ? "reference" : "waits";
    default: {
      const never: never = policy;
      return never;
    }
  }
}

/** When a policy's next stock buy could run: now (and how its price is checked), or the first minute it may. */
export type NextPolicyBuy = { now: true; mode: Exclude<PolicyBuyMode, "waits">; phase: MarketPhase } | { now: false; at: Date; phase: MarketPhase };

export function nextPolicyBuy(policy: PricingPolicy, at: Date, coverage: ReferenceCoverage): NextPolicyBuy {
  const phase = marketPhaseAt(at);
  const mode = policyBuyMode(policy, phase, coverage);
  if (mode !== "waits") return { now: true, mode, phase };
  return { now: false, at: firstMinuteWhere(at, (t) => policyBuyMode(policy, marketPhaseAt(t), coverage) !== "waits"), phase };
}

export const MARKET_PHASES = ["pre", "regular", "post", "overnight", "closed"] as const satisfies readonly MarketPhase[];
export const MarketPhaseSchema = z.enum(MARKET_PHASES);

/** A strategy's stock buys right now under its policy: whether one could run, how its price is checked, and when it may if not now. */
export const StockBuyWindow = z.object({
  policy: PricingPolicy,
  phase: MarketPhaseSchema,
  /** reference: checked against a current share price; dex: goes at the DEX price (ANY_TIME_DEX, no share price now); waits: not now. */
  mode: z.enum(["reference", "dex", "waits"]),
  /** ISO minute the next stock buy may start; null when one may start now. */
  nextAt: z.string().nullable(),
  /** Said when the policy isn't doing what its name says (an extended-hours policy with no source for those hours). */
  note: z.string().nullable(),
});
export type StockBuyWindow = z.infer<typeof StockBuyWindow>;

/** The US market now and which reference sources price the share in each part of the day: why a stock buy runs or waits. */
export const MarketStatus = z.object({
  at: z.string(),
  phase: MarketPhaseSchema,
  /** ISO minute the phase changes (the open, the close, the end of the weekend). */
  nextChangeAt: z.string(),
  coverage: z.object({ regular: z.number().int(), extended: z.number().int(), overnight: z.number().int() }),
  sources: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      configured: z.boolean(),
      /** The source's health: ok, failing for a while (open), or not configured (disabled). */
      state: z.string(),
      extendedHours: z.boolean(),
      overnight: z.boolean(),
    }),
  ),
});
export type MarketStatus = z.infer<typeof MarketStatus>;

/**
 * Set one pricing policy on several strategies at once (the owner's "apply to existing strategies"). dryRun (the default) only
 * says which would change. A change is a change of plan: their unsigned buys are replanned, and tokens set aside under the old
 * policy are looked at again at once.
 */
export const PricingPolicyApply = z.strictObject({
  policy: PricingPolicy,
  /** Left out: every open strategy whose basket holds a stock. */
  strategyIds: z.array(z.string()).max(200).optional(),
  dryRun: z.boolean().default(true),
});
export type PricingPolicyApply = z.input<typeof PricingPolicyApply>;

export const PricingPolicyApplyResult = z.object({
  policy: PricingPolicy,
  applied: z.boolean(),
  strategies: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      from: PricingPolicy,
      /** Whether its policy would change (false: it already has this one). */
      changes: z.boolean(),
      hasStocks: z.boolean(),
      /** Unsigned buys of it that the change replans. */
      unsignedBuys: z.number().int(),
      /** A premium limit has to be set first (stockRules.maxPremiumPct): this one is skipped. */
      needsPremiumLimit: z.boolean(),
    }),
  ),
});
export type PricingPolicyApplyResult = z.infer<typeof PricingPolicyApplyResult>;
