import { z } from "zod";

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
