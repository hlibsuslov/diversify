/**
 * Home's "Status and numbers": the same figures the block always showed, from the same server data, plus the edge
 * cases it used to get wrong (nothing tried, a failure hidden by rounding).
 */
import { describe, expect, it } from "vitest";
import type { Analytics } from "@diversify/shared";
import { periodDeposits, periodStats, successPercent } from "../src/features/home/home-stats-model.ts";

const day = (buys: number, volumeUsd: number, feesUsd: number, failed: number) => ({ day: "2026-12-01", buys, volumeUsd, feesUsd, failed });

function analytics(daily: Analytics["daily"], successRate: number | null): Analytics {
  return {
    range: "30d",
    includePaper: true,
    daily,
    strategies: [],
    totals: { investedUsd: 0, currentValueUsd: null, pnlUsd: null, feesUsd: daily.reduce((n, d) => n + d.feesUsd, 0), successRate },
  };
}

describe("period figures", () => {
  it("match the formulas the block used before", () => {
    const a = analytics([day(2, 30.5, 0.61, 0), day(0, 0, 0, 1), day(3, 41.25, 0.92, 0)], 5 / 6);
    const s = periodStats(a);
    // Old block: sums of the daily rows, round(rate*100), fees over buys, fees over volume.
    const old = {
      volume: a.daily.reduce((n, d) => n + d.volumeUsd, 0),
      buys: a.daily.reduce((n, d) => n + d.buys, 0),
      failed: a.daily.reduce((n, d) => n + d.failed, 0),
    };
    expect(s.volumeUsd).toBe(old.volume);
    expect(s.buys).toBe(old.buys);
    expect(s.failed).toBe(old.failed);
    expect(s.successPct).toBe(Math.round((a.totals.successRate ?? 0) * 100));
    expect(s.avgFeeUsd).toBe(a.totals.feesUsd / old.buys);
    expect(s.feeSharePct).toBe((a.totals.feesUsd / old.volume) * 100);
  });

  it("has no rate, fee or share when nothing was bought (no NaN, no invented 100%)", () => {
    const s = periodStats(analytics([day(0, 0, 0, 0), day(0, 0, 0, 0)], null));
    expect(s).toMatchObject({ buys: 0, failed: 0, volumeUsd: 0, successRate: null, successPct: null, avgFeeUsd: null, feeSharePct: null });
  });

  it("shows 0% when every try failed", () => {
    expect(periodStats(analytics([day(0, 0, 0, 3)], 0)).successPct).toBe(0);
  });

  it("never rounds a failure away", () => {
    expect(successPercent(0.996, 1)).toBe(99);
    expect(successPercent(1, 0)).toBe(100);
    expect(successPercent(0.984, 1)).toBe(98);
    expect(successPercent(Number.NaN, 0)).toBeNull();
  });
});

describe("deposits of the period", () => {
  const NOW = Date.parse("2026-12-16T12:00:00Z");
  const dep = (daysAgo: number, usd: number | null, status: "confirmed" | "ignored" = "confirmed") => ({
    status,
    detectedAt: new Date(NOW - daysAgo * 86_400_000).toISOString(),
    usdValue: usd,
  });

  it("counts the last 30 days, leaves out ignored ones and older ones", () => {
    const r = periodDeposits({ items: [dep(1, 10), dep(29, 5.5), dep(31, 100), dep(2, 7, "ignored"), dep(3, null)], total: 5 }, NOW);
    expect(r).toEqual({ count: 3, usd: 15.5, more: false });
  });

  it("says the count is a floor when the capped list is all recent", () => {
    expect(periodDeposits({ items: [dep(1, 1), dep(2, 1)], total: 40 }, NOW).more).toBe(true);
  });
});
