/**
 * The pricing policy drawn as a strip: the parts of a trading day (New York time) and the weekend, each filled by what the policy
 * does then, and where the market is now on it.
 */
import { describe, expect, it } from "vitest";
import { nowOnSchedule, SCHEDULE, scheduleOf } from "../src/features/strategies/policy-schedule.ts";

const ALL = { regular: 1, extended: 1, overnight: 1 };
const modes = (s: ReturnType<typeof scheduleOf>) => s.map((p) => `${p.phase}:${p.mode}`);

describe("the policy strip", () => {
  it("fills each part of the day by what the policy does then, widths adding up to the whole strip", () => {
    expect(modes(scheduleOf("ANY_TIME_DEX", ALL))).toEqual(["pre:reference", "regular:reference", "post:reference", "overnight:reference", "closed:dex"]);
    expect(modes(scheduleOf("STRICT_MARKET_HOURS", ALL))).toEqual(["pre:waits", "regular:reference", "post:waits", "overnight:waits", "closed:waits"]);
    // With no source for extended hours, the extended policy is the strict one, and buying at once goes at the DEX price outside the session.
    const sessionOnly = { regular: 1, extended: 0, overnight: 0 };
    expect(modes(scheduleOf("EXTENDED_HOURS", sessionOnly))).toEqual(modes(scheduleOf("STRICT_MARKET_HOURS", sessionOnly)));
    expect(modes(scheduleOf("ANY_TIME_DEX", sessionOnly))).toEqual(["pre:dex", "regular:reference", "post:dex", "overnight:dex", "closed:dex"]);
    const total = scheduleOf("ADAPTIVE", ALL).reduce((sum, p) => sum + p.width, 0);
    expect(total).toBeCloseTo(1, 10);
    expect(SCHEDULE.map((s) => s.phase)).toEqual(["pre", "regular", "post", "overnight", "closed"]);
  });

  it("puts now in its part of the day, as far into it as the clock is", () => {
    const total = SCHEDULE.reduce((sum, s) => sum + s.hours, 0);
    // 04:00 New York (09:00 UTC in winter): the start of pre-market, the start of the strip.
    expect(nowOnSchedule(new Date("2026-12-16T09:00:00Z"))).toBeCloseTo(0, 5);
    // 09:30: the open, after the 5.5 hours of pre-market.
    expect(nowOnSchedule(new Date("2026-12-16T14:30:00Z"))).toBeCloseTo(5.5 / total, 5);
    // 12:45: halfway through the session.
    expect(nowOnSchedule(new Date("2026-12-16T17:45:00Z"))).toBeCloseTo((5.5 + 3.25) / total, 5);
    // 02:00 into a trading day: three quarters of the night.
    expect(nowOnSchedule(new Date("2026-12-16T07:00:00Z"))).toBeCloseTo((5.5 + 6.5 + 4 + 6) / total, 5);
    // Saturday: the middle of the weekend part.
    expect(nowOnSchedule(new Date("2026-12-19T15:00:00Z"))).toBeCloseTo((24 + 3) / total, 5);
  });
});
