import { describe, expect, it } from "vitest";
import {
  type AssetIdentity,
  assetHistory,
  buildPortfolio,
  CASH,
  periodResult,
  type PortfolioInput,
  type PortfolioTrade,
  rollup,
  rollupBy,
  type TokenPrices,
  tokenKey,
} from "@diversify/shared";

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";
const NOW = Date.parse("2026-12-05T10:00:00Z");
const days = (from: number, ...closes: number[]) => new Map(closes.map((c, i) => [`2026-12-${String(from + i).padStart(2, "0")}`, c]));
const priced = (now: number | null, closes: Map<string, number> = new Map()): TokenPrices => ({ now, days: closes, stable: false });

const trade = (day: number, over: Partial<PortfolioTrade> = {}): PortfolioTrade => ({
  at: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`,
  strategyId: "s1",
  walletId: "w1",
  chain: "bsc",
  address: A,
  quantity: 1,
  usd: 10,
  feeUsd: 0.01,
  sold: null,
  ...over,
});
const identity = (id: string): AssetIdentity => ({ id, kind: "crypto", symbol: id.toUpperCase(), name: id });
const input = (trades: PortfolioTrade[], prices: Record<string, TokenPrices> = {}): PortfolioInput => ({
  now: NOW,
  trades,
  assets: new Map([
    [tokenKey("bsc", A), identity("a")],
    [tokenKey("bsc", B), identity("b")],
  ]),
  symbols: new Map(),
  prices: new Map(Object.entries(prices).map(([address, p]) => [tokenKey("bsc", address), p])),
});

describe("the days of a portfolio", () => {
  it("money added on a day is not a gain: profit moves with prices only", () => {
    const { series } = buildPortfolio(input([trade(1), trade(3, { quantity: 0.5, usd: 10 })], { [A]: priced(30, days(1, 10, 20, 20, 24)) }));
    expect(series.map((p) => [p.day.slice(8), p.valueUsd, p.investedUsd])).toEqual([
      ["01", 10, 10],
      ["02", 20, 10],
      ["03", 30, 20],
      ["04", 36, 20],
      ["05", 45, 20],
    ]);
    expect(periodResult(series, 2)).toEqual({ gainUsd: 15, addedUsd: 0, gainPct: 50 });
    expect(periodResult(series, 3)).toEqual({ gainUsd: 15, addedUsd: 10, gainPct: 50 });
    // Longer than the series, and all of it: from nothing.
    expect(periodResult(series, 90)).toEqual({ gainUsd: 25, addedUsd: 20, gainPct: 125 });
    expect(periodResult(series, null)).toEqual(periodResult(series, 90));
  });

  it("a day without a price keeps the last one; without any history the buys' own prices stand in, and the asset says so", () => {
    const p = buildPortfolio(input([trade(1), trade(4, { quantity: 1, usd: 14 })], { [A]: priced(null) }));
    expect(p.series.map((x) => x.valueUsd)).toEqual([10, 10, 10, 28, 28]);
    expect(p.assets[0]).toMatchObject({ stale: true, estimated: true });
    const known = buildPortfolio(input([trade(1)], { [A]: priced(12, days(2, 11, 11)) }));
    expect(known.series.map((x) => x.valueUsd)).toEqual([10, 11, 11, 11, 12]);
    expect(known.assets[0]).toMatchObject({ stale: false, estimated: false });
  });

  it("one noted price does not make a history", () => {
    expect(buildPortfolio(input([trade(1)], { [A]: priced(12, days(4, 11)) })).assets[0]!.estimated).toBe(true);
    expect(buildPortfolio(input([trade(1)], { [A]: priced(12, days(3, 11, 11)) })).assets[0]!.estimated).toBe(false);
  });

  it("a buy of today without history is no estimate, and no trades make no days", () => {
    expect(buildPortfolio(input([trade(5)], { [A]: priced(10) })).assets[0]!.estimated).toBe(false);
    expect(buildPortfolio(input([]))).toEqual({ assets: [], positions: [], series: [], skipped: 0 });
  });

  it("a buy without a recorded cost takes the price of its day, and is left out when there is none", () => {
    const p = buildPortfolio(input([trade(2, { usd: null, quantity: 2 }), trade(2, { usd: null, address: B })], { [A]: priced(9, days(2, 7)) }));
    expect(p.positions).toHaveLength(1);
    expect(p.positions[0]).toMatchObject({ costUsd: 14, valueUsd: 18 });
    expect(p.skipped).toBe(1);
  });
});

describe("conversions", () => {
  it("a sale takes its share of the average cost and keeps what it earned", () => {
    const sale = trade(3, { strategyId: null, address: null, usd: 15, quantity: 15, sold: { address: A, quantity: 1 } });
    const p = buildPortfolio(input([trade(1), trade(2, { usd: 14 }), sale], { [A]: priced(16) }));
    expect(p.positions).toHaveLength(1);
    expect(p.positions[0]).toMatchObject({ quantity: 1, costUsd: 12, realizedUsd: 3, valueUsd: 16, boughtUsd: 24 });
    const sum = rollup(p.positions);
    // 24 went in, 15 came back out, 16 is left.
    expect(sum).toMatchObject({ investedUsd: 9, pnlUsd: 7 });
    expect(p.series.at(-1)).toMatchObject({ investedUsd: 9, valueUsd: 16 });
  });

  it("one asset turned into another adds no money", () => {
    const swap = trade(2, { strategyId: null, address: B, quantity: 4, usd: 12, sold: { address: A, quantity: 1 } });
    const p = buildPortfolio(input([trade(1), swap], { [A]: priced(12), [B]: priced(3) }));
    expect(rollup(p.positions)).toMatchObject({ investedUsd: 10, valueUsd: 12, pnlUsd: 2, assets: 1 });
    expect(p.series.at(-1)!.investedUsd).toBe(10);
  });

  it("sells no more than this wallet bought", () => {
    const more = trade(2, { strategyId: null, address: null, usd: 60, sold: { address: A, quantity: 5 } });
    const p = buildPortfolio(input([trade(1), more], { [A]: priced(12) }));
    expect(p.positions[0]).toMatchObject({ quantity: 0, costUsd: 0, realizedUsd: 2 });
    const elsewhere = buildPortfolio(input([trade(1), { ...more, walletId: "w2" }], { [A]: priced(12) }));
    expect(elsewhere.positions[0]).toMatchObject({ quantity: 1, costUsd: 10, realizedUsd: 0 });
  });
});

describe("splits", () => {
  const trades = [
    trade(1),
    trade(1, { strategyId: "s2", usd: 20, quantity: 2 }),
    trade(2, { strategyId: "s2", address: B, usd: 30 }),
    trade(2, { address: CASH, usd: 5, quantity: 5 }),
  ];
  const prices = { [A]: priced(15), [B]: priced(24) };

  it("every split adds up to the same total", () => {
    const { positions } = buildPortfolio(input(trades, prices));
    const total = rollup(positions);
    expect(total).toMatchObject({ valueUsd: 74, boughtUsd: 65, pnlUsd: 9 });
    for (const groups of [rollupBy(positions, (p) => p.strategyId ?? "none"), rollupBy(positions, (p) => p.assetId), rollupBy(positions, (p) => p.chain)]) {
      expect(groups.reduce((n, g) => n + g.pnlUsd, 0)).toBeCloseTo(total.pnlUsd);
      expect(groups.reduce((n, g) => n + g.share, 0)).toBeCloseTo(100);
    }
  });

  it("the strategies' series add up to the whole one, and a filter leaves the other trades out", () => {
    const all = buildPortfolio(input(trades, prices));
    const [one, two] = ["s1", "s2"].map((strategyId) => buildPortfolio(input(trades, prices), { strategyId }));
    expect(one!.positions.every((p) => p.strategyId === "s1")).toBe(true);
    expect(one!.series.at(-1)!.valueUsd + two!.series.at(-1)!.valueUsd).toBe(all.series.at(-1)!.valueUsd);
  });

  it("an asset's history starts at its first buy and lists its buys", () => {
    const h = assetHistory(input(trades, prices), "b");
    expect(h.series[0]!.day).toBe("2026-12-02");
    expect(h.buys).toEqual([{ at: trades[2]!.at, strategyId: "s2", chain: "bsc", usd: 30, quantity: 1, priceUsd: 30 }]);
  });
});
