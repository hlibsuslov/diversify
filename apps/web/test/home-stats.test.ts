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
  formatFeeCents,
  heldTokens,
  orderStrategies,
  periodDays,
  periodDeposits,
  periodStats,
  purchaseBars,
  soonestBuy,
  successPercent,
} from "../src/features/home/home-stats-model.ts";

const row = (day: string, volumeUsd: number, buys = 1, failed = 0, feesUsd = 0.01 * buys) => ({ day, buys, volumeUsd, feesUsd, failed });
/** Late in the evening in UTC: the day does not follow the viewer's clock. */
const NOW = Date.parse("2026-12-16T23:30:00Z");
const sum = (list: readonly { usd: number }[]) => list.reduce((n, b) => n + b.usd, 0);

describe("the figures of a period", () => {
  const daily: Analytics["daily"] = [
    row("2026-11-16", 100, 9, 9, 5),
    row("2026-11-17", 30.5, 2, 0, 0.61),
    row("2026-12-01", 0, 0, 1, 0),
    row("2026-12-16", 41.25, 3, 0, 0.92),
  ];

  it("sum its own days: today and the 29 before it", () => {
    const days = periodDays(daily, "30", NOW);
    expect(days).toEqual({ from: "2026-11-17", to: "2026-12-16" });
    const s = periodStats(daily, days);
    expect(s).toMatchObject({ buys: 5, failed: 1, volumeUsd: 71.75, successPct: 83.3 });
    expect(s.avgFeeUsd).toBeCloseTo(1.53 / 5);
    expect(s.feeSharePct).toBeCloseTo((1.53 / 71.75) * 100);
  });

  it("have no rate, fee or share when nothing was bought (no NaN, no invented 100%)", () => {
    expect(periodStats([], periodDays([], "7", NOW))).toEqual({
      from: "2026-12-10",
      buys: 0,
      failed: 0,
      volumeUsd: 0,
      successPct: null,
      avgFeeUsd: null,
      feeSharePct: null,
    });
  });

  it("show 0% when every try failed, and never round a failure away", () => {
    expect(successPercent(0, 3)).toBe(0);
    expect(successPercent(226 / 228, 2)).toBe(99.1);
    expect(successPercent(0.9997, 1)).toBe(99.9);
    expect(successPercent(1, 0)).toBe(100);
    expect(successPercent(Number.NaN, 0)).toBeNull();
  });

  it("of all time start with the first buy or try, and leave nothing out when the server's day is ahead", () => {
    const days = periodDays([row("2026-01-01", 0, 0), row("2026-03-05", 5), row("2026-12-17", 7)], "all", NOW);
    expect(days).toEqual({ from: "2026-03-05", to: "2026-12-17" });
  });
});

describe("deposits of the period", () => {
  const dep = (detectedAt: string, usdValue: number | null, status: "confirmed" | "ignored" = "confirmed") => ({ status, detectedAt, usdValue });

  it("counts from the start of its first day, without the ignored ones", () => {
    const items = [
      dep("2026-12-15T10:00:00Z", 10),
      dep("2026-11-17T00:00:00Z", 5.5),
      dep("2026-11-16T23:59:59Z", 100),
      dep("2026-12-14T00:00:00Z", 7, "ignored"),
    ];
    expect(periodDeposits({ items: [...items, dep("2026-12-13T00:00:00Z", null)], total: 5 }, "2026-11-17")).toEqual({ count: 3, usd: 15.5, more: false });
    expect(periodDeposits({ items, total: 4 }, null)).toMatchObject({ count: 3, usd: 115.5 });
  });

  it("says it is a floor when the capped list ends inside the period, ignored ones or not", () => {
    const items = [dep("2026-12-15T00:00:00Z", 1), dep("2026-12-14T00:00:00Z", 1, "ignored")];
    expect(periodDeposits({ items, total: 40 }, "2026-12-01").more).toBe(true);
    expect(periodDeposits({ items, total: 40 }, "2026-12-15").more).toBe(false);
  });
});

describe("the bars: what was bought in each day, week or month", () => {
  const history = [row("2025-10-01", 100), row("2026-02-28", 20), row("2026-12-03", 10), row("2026-12-14", 4.5), row("2026-12-16", 5.5)];
  const barsOf = (period: Parameters<typeof periodDays>[1], daily: Analytics["daily"] = history) => purchaseBars(daily, periodDays(daily, period, NOW));

  it("a day without buys keeps its place, and the last bar has the all-time total", () => {
    const { unit, bars } = barsOf("7");
    expect(unit).toBe("day");
    expect(bars.map((b) => b.usd)).toEqual([0, 0, 0, 0, 4.5, 0, 5.5]);
    expect(bars[0]).toEqual({ from: "2026-12-10", to: "2026-12-10", usd: 0, total: 130 });
    expect(bars.at(-1)?.total).toBe(140);
  });

  it("90 days are weeks up to today, only the first one short", () => {
    const { unit, bars } = barsOf("90");
    expect(unit).toBe("week");
    expect(bars).toHaveLength(13);
    expect(bars[0]).toMatchObject({ from: "2026-09-18", to: "2026-09-23" });
    expect(bars.at(-1)).toEqual({ from: "2026-12-10", to: "2026-12-16", usd: 10, total: 140 });
  });

  it("a year is calendar months, cut at both ends of the period", () => {
    const { unit, bars } = barsOf("365");
    expect(unit).toBe("month");
    expect(bars[0]).toMatchObject({ from: "2025-12-17", to: "2025-12-31" });
    expect(bars.find((b) => b.from === "2026-02-01")).toMatchObject({ to: "2026-02-28", usd: 20, total: 120 });
    expect(bars.at(-1)).toMatchObject({ from: "2026-12-01", to: "2026-12-16", usd: 20 });
  });

  it("a history of two days is shown in its week", () => {
    expect(barsOf("all", [row("2026-12-15", 3), row("2026-12-16", 4)]).bars).toHaveLength(7);
  });

  it("add up to the period's figure, whatever the period", () => {
    for (const period of ["7", "30", "90", "365", "all"] as const) {
      const days = periodDays(history, period, NOW);
      expect(sum(purchaseBars(history, days).bars)).toBe(periodStats(history, days).volumeUsd);
    }
    expect(sum(barsOf("all").bars)).toBe(140);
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
    expect(periodDeposits({ items, total: 3 }, null)).toMatchObject({ count: 1, usd: 5 });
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
    const tree = createElement(QueryClientProvider, { client }, createElement(I18nProvider, null, createElement(HoldingsMix)));
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, tree));
    expect(html).toContain("cbBTC");
    expect(html).toContain("WBTC");
  });
});
