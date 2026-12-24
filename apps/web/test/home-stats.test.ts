/**
 * Home's "Status and numbers": the same figures the block always showed, from the same server data, plus the edge
 * cases it used to get wrong (nothing tried, a failure hidden by rounding).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import type { Analytics, Portfolio, Strategy } from "@diversify/shared";
import { HoldingsMix } from "../src/features/home/holdings-mix.tsx";
import { I18nProvider } from "../src/lib/i18n/provider.tsx";
import { setLocale } from "../src/lib/i18n/index.ts";
import {
  boughtSeries,
  feePerBuySeries,
  formatFeeCents,
  heldTokens,
  orderStrategies,
  periodDeposits,
  periodStats,
  soonestBuy,
  successPercent,
} from "../src/features/home/home-stats-model.ts";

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

describe("the hero chart: running total of what was bought", () => {
  const row = (d: string, volumeUsd: number, buys = 1) => ({ day: d, buys, volumeUsd, feesUsd: 0.01 * buys, failed: 0 });

  it("fills the days without buys, starts from what was bought before the window and ends on the all-time total", () => {
    const s = boughtSeries([row("2026-10-01", 100), row("2026-12-14", 10), row("2026-12-16", 5.5)], "2026-12-16", 3);
    expect(s).toEqual([
      { day: "2026-12-14", usd: 10, total: 110 },
      { day: "2026-12-15", usd: 0, total: 110 },
      { day: "2026-12-16", usd: 5.5, total: 115.5 },
    ]);
  });

  it("has 30 days by default, crosses month ends and ignores rows after today", () => {
    const s = boughtSeries([row("2026-12-17", 99)], "2026-12-01");
    expect(s).toHaveLength(30);
    expect(s[0]?.day).toBe("2026-11-02");
    expect(s.at(-1)).toEqual({ day: "2026-12-01", usd: 0, total: 0 });
  });

  it("averages the fee per buy per day, nothing on a day without buys", () => {
    const fees = feePerBuySeries([row("2026-12-15", 10, 4), { ...row("2026-12-16", 0, 0), failed: 2, feesUsd: 0.02 }], "2026-12-16", 3);
    expect(fees).toEqual([null, 0.01, null]);
  });
});

describe("fee per buy in cents", () => {
  afterEach(() => setLocale("en"));

  it("writes a fraction of a dollar in cents, with one decimal under ten cents", () => {
    expect(formatFeeCents(0.004)).toBe("0.4¢");
    expect(formatFeeCents(0.0123)).toBe("1.2¢");
    expect(formatFeeCents(0.0996)).toBe("10¢");
    expect(formatFeeCents(0.284)).toBe("28¢");
  });

  it("never shows a paid fee as zero, and switches to dollars at a dollar", () => {
    expect(formatFeeCents(0.0004)).toBe("< 0.1¢");
    expect(formatFeeCents(0)).toBe("0¢");
    expect(formatFeeCents(0.996)).toBe("$1.00");
    expect(formatFeeCents(2.5)).toBe("$2.50");
    expect(formatFeeCents(null)).toBe("—");
    expect(formatFeeCents(Number.NaN)).toBe("—");
  });

  it("uses the language's decimal comma", () => {
    setLocale("uk");
    expect(formatFeeCents(0.004)).toBe("0,4 ¢");
    expect(formatFeeCents(0.0004)).toBe("< 0,1 ¢");
  });
});

describe("strategies in the block", () => {
  const s = (enabled: boolean, nextRunAt: string | null, potUsd = 0) => ({ enabled, state: { nextRunAt, potUsd } }) as unknown as Strategy;

  it("puts running strategies first, the soonest buy at the top, then the fuller pot", () => {
    const a = s(false, "2026-12-16T13:00:00Z", 50);
    const b = s(true, null, 30);
    const c = s(true, "2026-12-17T00:00:00Z");
    const d = s(true, "2026-12-16T15:00:00Z");
    const e = s(true, null, 80);
    expect(orderStrategies([a, b, c, d, e])).toEqual([d, c, e, b, a]);
  });

  it("knows the soonest timed buy of a running strategy", () => {
    expect(soonestBuy([s(false, "2026-12-16T13:00:00Z"), s(true, "2026-12-18T00:00:00Z"), s(true, "2026-12-17T00:00:00Z")])).toBe("2026-12-17T00:00:00Z");
    expect(soonestBuy([s(true, null), s(false, "2026-12-16T13:00:00Z")])).toBeNull();
  });
});

describe("money from the strategy's own other chain", () => {
  it("is not counted as a deposit, linked to its move or not yet", () => {
    const at = new Date().toISOString();
    const items = [
      { status: "confirmed" as const, detectedAt: at, usdValue: 5 },
      { status: "ignored" as const, detectedAt: at, usdValue: 2.47, lane: { moveId: "m1" } },
      { status: "pending" as const, detectedAt: at, usdValue: 2.47, lane: { moveId: null } },
    ];
    expect(periodDeposits({ items, total: 3 }, Date.now())).toMatchObject({ count: 1, usd: 5 });
  });
});

describe("what is held", () => {
  const position = (over: Partial<Portfolio["positions"][number]>): Portfolio["positions"][number] => ({
    assetId: "crypto:BTC",
    strategyId: "s1",
    chain: "ethereum",
    address: "0xb7c",
    quantity: 1,
    costUsd: 10,
    valueUsd: 10,
    boughtUsd: 10,
    realizedUsd: 0,
    feesUsd: 0,
    buys: 1,
    firstBuyAt: "2026-01-01T00:00:00Z",
    lastBuyAt: "2026-01-01T00:00:00Z",
    ...over,
  });
  const portfolio: Portfolio = {
    generatedAt: "2026-12-24T00:00:00Z",
    mode: "live",
    buys: { live: 4, paper: 0 },
    strategies: [{ id: "s1", name: "Weekly", archived: false }],
    assets: [
      {
        id: "crypto:BTC",
        kind: "crypto",
        symbol: "BTC",
        name: "Bitcoin",
        tokens: [
          { chain: "ethereum", address: "0xb7c", symbol: "WBTC" },
          { chain: "solana", address: "cbbtc", symbol: "cbBTC" },
        ],
        stale: false,
        estimated: false,
      },
    ],
    // Bought almost a year ago, by hand too, and on another chain than the strategy's own.
    positions: [
      position({}),
      position({ strategyId: null, valueUsd: 5 }),
      position({ chain: "solana", address: "cbbtc", valueUsd: 25 }),
      position({ valueUsd: 0 }),
    ],
    series: [],
    skipped: 0,
  };

  it("adds up a token's positions, old and made by hand, each on its own chain", () => {
    expect(heldTokens(portfolio)).toEqual([
      { chain: "solana", token: "cbbtc", symbol: "cbBTC", value: 25 },
      { chain: "ethereum", token: "0xb7c", symbol: "WBTC", value: 15 },
    ]);
  });

  it("is what Home shows, not the buys of the last 30 days", () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
    client.setQueryData(["analytics", "portfolio", {}], portfolio);
    client.setQueryData(["analytics", { range: "30d", includePaper: true }], analytics([], null));
    const tree = createElement(QueryClientProvider, { client }, createElement(I18nProvider, null, createElement(HoldingsMix)));
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, tree));
    expect(html).toContain("cbBTC");
    expect(html).toContain("WBTC");
  });
});
