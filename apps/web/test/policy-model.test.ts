/**
 * The pure parts of the stock pricing policy in the panel: the live "next buy" line under each policy, countdown and UTC time
 * texts, the one-line reason a strategy's stocks wait, the premium example and a hold's numbers.
 */
import { describe, expect, it } from "vitest";
import { PRICING_POLICIES, type ReferenceCoverage, type StockWait } from "@diversify/shared";
import {
  holdDetail,
  isRecommendedPolicy,
  livePremium,
  nextBuyOf,
  nextBuyOfWindow,
  nextBuyText,
  POLICY_ORDER,
  premiumExample,
  SAFEST_POLICIES,
  stockWaitLine,
} from "../src/features/strategies/policy-model.ts";
import { pricedBy, spanText, utcTimeText } from "../src/lib/market-time.ts";

const at = (iso: string) => new Date(iso);
/** The issuer's API prices pre/after-hours and overnight; one source in every part of the day. */
const COVERAGE: ReferenceCoverage = { regular: 1, extended: 1, overnight: 1 };
const NO_EXTENDED: ReferenceCoverage = { regular: 1, extended: 0, overnight: 0 };
/** Thursday 17 December 2026, 07:00 in New York: the pre-market. */
const PRE_MARKET = at("2026-12-17T12:00:00Z");

const wait = (over: Partial<StockWait>): StockWait => ({
  token: "0xabc0000000000000000000000000000000000001",
  symbol: "IBMx",
  code: "premium",
  reason: null,
  nextCheckAt: null,
  ...over,
});

describe("the policy cards", () => {
  it("list every policy once, the fast default first", () => {
    expect([...POLICY_ORDER].sort()).toEqual([...PRICING_POLICIES].sort());
    expect(POLICY_ORDER[0]).toBe("ANY_TIME_DEX");
  });

  it("recommend buying at once, and call the strict and the verified ones the safest", () => {
    expect(PRICING_POLICIES.filter(isRecommendedPolicy)).toEqual(["ANY_TIME_DEX"]);
    expect([...SAFEST_POLICIES].sort()).toEqual(["STRICT_MARKET_HOURS", "TWENTY_FOUR_SEVEN_VERIFIED"]);
  });
});

describe("countdown and time texts", () => {
  it("count whole minutes up, in minutes, hours or days", () => {
    expect(spanText(0)).toBe("1 min");
    expect(spanText(30_000)).toBe("1 min");
    expect(spanText(37 * 60_000)).toBe("37 min");
    expect(spanText(60 * 60_000)).toBe("1 h");
    expect(spanText((2 * 60 + 37) * 60_000)).toBe("2 h 37 min");
    expect(spanText(24 * 60 * 60_000)).toBe("1 d");
    expect(spanText((2 * 24 + 17) * 60 * 60_000)).toBe("2 d 17 h");
  });

  it("give the time in UTC, with the weekday once it is not today", () => {
    expect(utcTimeText(at("2026-12-17T14:30:00Z"), PRE_MARKET)).toBe("14:30 UTC");
    expect(utcTimeText(at("2026-12-21T14:30:00Z"), PRE_MARKET)).toBe("Mon 14:30 UTC");
    expect(utcTimeText(at("2026-12-18T00:05:00Z"), at("2026-12-17T23:50:00Z"))).toBe("Fri 00:05 UTC");
  });
});

describe("the live next-buy line", () => {
  const line = (policy: (typeof PRICING_POLICIES)[number], now: Date, coverage: ReferenceCoverage) => nextBuyText(nextBuyOf(policy, now, coverage), now);

  it("says now and how the price is checked, or when the next window opens", () => {
    expect(line("ANY_TIME_DEX", PRE_MARKET, COVERAGE)).toBe("Next buy could run: now, checked against the share price");
    expect(line("EXTENDED_HOURS", PRE_MARKET, COVERAGE)).toBe("Next buy could run: now, checked against the share price");
    // The strict policy waits for 09:30 New York = 14:30 UTC, two and a half hours away.
    expect(line("STRICT_MARKET_HOURS", PRE_MARKET, COVERAGE)).toBe("Next buy could run: 14:30 UTC (in 2 h 30 min)");
    // Adaptive needs two agreeing prices outside the session; one source is not enough.
    expect(line("ADAPTIVE", PRE_MARKET, COVERAGE)).toBe("Next buy could run: 14:30 UTC (in 2 h 30 min)");
  });

  it("goes at the DEX price when nothing prices the share, and the other policies wait for what they need", () => {
    const saturday = at("2026-12-19T12:00:00Z");
    expect(line("ANY_TIME_DEX", saturday, COVERAGE)).toBe("Next buy could run: now, at the DEX price");
    // A verified price comes back with the Sunday evening overnight session (20:00 New York = Monday 01:00 UTC).
    expect(line("TWENTY_FOUR_SEVEN_VERIFIED", saturday, COVERAGE)).toBe("Next buy could run: Mon 01:00 UTC (in 1 d 13 h)");
    // Without a source for extended hours the extended policy is the strict one.
    expect(line("EXTENDED_HOURS", PRE_MARKET, NO_EXTENDED)).toBe("Next buy could run: 14:30 UTC (in 2 h 30 min)");
  });

  it("says the weekday when the next window is not today", () => {
    expect(line("STRICT_MARKET_HOURS", at("2026-12-18T21:30:00Z"), COVERAGE)).toBe("Next buy could run: Mon 14:30 UTC (in 2 d 17 h)");
  });

  it("reads the server's own window of a strategy the same way", () => {
    expect(nextBuyOfWindow({ policy: "ANY_TIME_DEX", phase: "pre", mode: "dex", nextAt: null, note: null })).toEqual({ now: true, mode: "dex" });
    const waits = nextBuyOfWindow({ policy: "STRICT_MARKET_HOURS", phase: "pre", mode: "waits", nextAt: "2026-12-17T14:30:00.000Z", note: null });
    expect(waits).toEqual({ now: false, at: at("2026-12-17T14:30:00.000Z") });
    expect(nextBuyOfWindow({ policy: "STRICT_MARKET_HOURS", phase: "pre", mode: "waits", nextAt: null, note: null })).toBeNull();
  });
});

describe("the premium example", () => {
  it("is the fixed one without a premium of the strategy's own", () => {
    expect(premiumExample(null, 2)).toBe("Example: pre-market IBMx was 3.2% above the share. With a 2% limit it waits; with 4% it buys.");
    expect(premiumExample({ symbol: "IBMx", premiumPct: 3.2 }, null)).toBe(premiumExample(null, null));
  });

  it("uses the real premium and the limit in the form: waits above it, buys within it", () => {
    const live = livePremium([wait({ code: "session" }), wait({ symbol: "TSLAx", premiumPct: 3.2, limitPct: 2 })]);
    expect(live).toEqual({ symbol: "TSLAx", premiumPct: 3.2 });
    expect(premiumExample(live, 2)).toBe("Now: TSLAx is 3.2% above the share. At 2% it waits; at 4% it buys.");
    expect(premiumExample(live, 4)).toBe("Now: TSLAx is 3.2% above the share, within your 4%: it buys.");
    expect(livePremium([wait({ code: "session" })])).toBeNull();
  });
});

describe("why stocks wait, in one line", () => {
  const now = PRE_MARKET;

  it("names one token with its numbers", () => {
    expect(stockWaitLine([wait({ premiumPct: 3.2, limitPct: 2 })], "ANY_TIME_DEX", now)).toBe("IBMx premium 3.2% > 2%");
    expect(stockWaitLine([wait({ code: "last_close_premium", premiumPct: 6, limitPct: 5 })], "ANY_TIME_DEX", now)).toBe("IBMx 6% over last close > 5%");
    expect(stockWaitLine([wait({ symbol: "Vx", code: "independent_price", minUsd: 1.6667 })], "ANY_TIME_DEX", now)).toBe("Vx needs ≥ $1.67 per buy");
    expect(stockWaitLine([wait({ code: "no_reference_price" })], "TWENTY_FOUR_SEVEN_VERIFIED", now)).toBe("IBMx has no share price yet");
  });

  it("says the session and when it opens for a policy that waits for it", () => {
    const session = wait({ code: "session", nextCheckAt: "2026-12-17T14:30:00.000Z" });
    expect(stockWaitLine([session], "STRICT_MARKET_HOURS", now)).toBe("Waiting for the session · 14:30 UTC");
    expect(stockWaitLine([wait({ code: "session_closed", nextCheckAt: "2026-12-21T14:30:00.000Z" })], "ADAPTIVE", now)).toBe(
      "Waiting for the session · Mon 14:30 UTC",
    );
  });

  it("never says the session under a policy that buys at once", () => {
    const session = wait({ code: "session", nextCheckAt: "2026-12-17T14:30:00.000Z" });
    expect(stockWaitLine([session], "ANY_TIME_DEX", now)).toBe("IBMx waits");
    expect(stockWaitLine([session, { ...session, symbol: "TSLAx" }], "ANY_TIME_DEX", now)).toBe("2 stocks wait · next check 14:30 UTC");
  });

  it("counts several, with the reason they share or the next check", () => {
    const session = (symbol: string) => wait({ symbol, code: "session", nextCheckAt: "2026-12-17T14:30:00.000Z" });
    expect(stockWaitLine([session("A"), session("B"), session("C")], "STRICT_MARKET_HOURS", now)).toBe("3 stocks wait · for the session · 14:30 UTC");
    const premium = (symbol: string) => wait({ symbol, premiumPct: 3.2, limitPct: 2 });
    expect(stockWaitLine([premium("A"), premium("B")], "ANY_TIME_DEX", now)).toBe("2 stocks wait · premium over the limit");
    const mixed = [premium("A"), wait({ symbol: "B", code: "no_reference_price", nextCheckAt: "2026-12-17T13:00:00.000Z" })];
    expect(stockWaitLine(mixed, "ANY_TIME_DEX", now)).toBe("2 stocks wait · next check 13:00 UTC");
  });

  it("is nothing when nothing waits, and the plain name when the numbers are missing", () => {
    expect(stockWaitLine([], "ANY_TIME_DEX", now)).toBeNull();
    expect(stockWaitLine([wait({ code: "premium" })], "ANY_TIME_DEX", now)).toBe("IBMx waits");
  });
});

describe("a held token's numbers", () => {
  it("say the premium against the limit and the smallest buy that passes", () => {
    expect(holdDetail({ code: "premium", premiumPct: 3.2, limitPct: 2 })).toBe("premium 3.2% > 2%");
    expect(holdDetail({ code: "independent_price", minUsd: 1.6667 })).toBe("needs ≥ $1.67 per buy");
    expect(holdDetail({ code: "session" })).toBeNull();
    expect(holdDetail(undefined)).toBeNull();
  });
});

describe("which sources price the share", () => {
  it("counts the ones that cover the phase; a closed market has none", () => {
    const c: ReferenceCoverage = { regular: 3, extended: 2, overnight: 1 };
    expect(pricedBy("regular", c)).toBe(3);
    expect(pricedBy("pre", c)).toBe(2);
    expect(pricedBy("post", c)).toBe(2);
    expect(pricedBy("overnight", c)).toBe(1);
    expect(pricedBy("closed", c)).toBe(0);
  });
});
