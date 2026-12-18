import { nextPolicyBuy, type PricingPolicy, type ReferenceCoverage, type StockBuyWindow } from "@diversify/shared";
import { nextUsExtendedOpen, nextUsMarketOpen, usSessionAt, type UsSession } from "./market-hours.ts";

/**
 * The time side of a strategy's pricing policy (shared/pricing-policy.ts): may a stock buy start now, from the clock and the
 * calendar alone? The price side (a current reference, two that agree) is decided by the reference service when the buy is
 * quoted; this gate only stops the buys that can't go ahead whatever the prices say, before anything is quoted.
 */

/** Which of a stock buy's checks said no, for the verdict, the preview and the held token. */
export type PricingCheck = "market_session" | "reference_price" | "reference_agreement" | "corporate_action" | "premium" | "issuer_halt";

export interface StockWindow {
  /** A stock buy may start now (the price checks still apply). */
  open: boolean;
  session: UsSession;
  /** The policy that applies: EXTENDED_HOURS is STRICT_MARKET_HOURS while no source prices extended hours. */
  effective: PricingPolicy;
  /** Closed: when to look again. */
  nextCheckAt: Date | null;
  /** Said to the owner when the policy isn't doing what its name says. */
  note: string | null;
}

export const NO_EXTENDED_SOURCE =
  "no reference price source covers pre-market and after-hours, so this policy waits for the regular session like STRICT_MARKET_HOURS";

/**
 * STRICT_MARKET_HOURS waits for the regular session; EXTENDED_HOURS for any session (pre-market, regular, after-hours), but only
 * when a source prices extended hours; ADAPTIVE, TWENTY_FOUR_SEVEN_VERIFIED and ANY_TIME_DEX have no time gate: their price checks decide.
 */
export function stockWindow(policy: PricingPolicy, at: Date, opts: { extendedSource: boolean }): StockWindow {
  const session = usSessionAt(at);
  if (policy === "ADAPTIVE" || policy === "TWENTY_FOUR_SEVEN_VERIFIED" || policy === "ANY_TIME_DEX")
    return { open: true, session, effective: policy, nextCheckAt: null, note: null };
  const extended = policy === "EXTENDED_HOURS" && opts.extendedSource;
  const open = session === "regular" || (extended && session !== "closed");
  return {
    open,
    session,
    effective: extended ? "EXTENDED_HOURS" : "STRICT_MARKET_HOURS",
    nextCheckAt: open ? null : extended ? nextUsExtendedOpen(at) : nextUsMarketOpen(at),
    note: policy === "EXTENDED_HOURS" && !opts.extendedSource ? NO_EXTENDED_SOURCE : null,
  };
}

/**
 * A strategy's stock buys right now, for the panel and agents: whether its policy lets one run, how the price is checked then
 * (against a share price, or at the DEX price), and the first minute it may when not now. From the calendar and the configured
 * sources (shared/pricing-policy.ts), the same model the reference service waits by.
 */
export function stockBuyWindow(policy: PricingPolicy, at: Date, coverage: ReferenceCoverage): StockBuyWindow {
  const next = nextPolicyBuy(policy, at, coverage);
  return {
    policy,
    phase: next.phase,
    mode: next.now ? next.mode : "waits",
    nextAt: next.now ? null : next.at.toISOString(),
    note: policy === "EXTENDED_HOURS" && coverage.extended === 0 ? NO_EXTENDED_SOURCE : null,
  };
}
