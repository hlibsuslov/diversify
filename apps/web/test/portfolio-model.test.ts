import { describe, expect, it } from "vitest";
import type { PortfolioPoint, PortfolioPosition } from "@diversify/shared";
import { assetRows, inRange, movers, pricePoints, signedUsd, sortRows } from "@/features/portfolio/portfolio-model";

const position = (assetId: string, costUsd: number, valueUsd: number, over: Partial<PortfolioPosition> = {}): PortfolioPosition => ({
  assetId,
  strategyId: "s1",
  chain: "bsc",
  address: `0x${assetId}`,
  quantity: 2,
  costUsd,
  valueUsd,
  boughtUsd: costUsd,
  realizedUsd: 0,
  feesUsd: 0,
  buys: 1,
  firstBuyAt: "2026-12-01T00:00:00.000Z",
  lastBuyAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const asset = (id: string, kind: "crypto" | "cash" = "crypto") => ({ id, kind, symbol: id, name: id, tokens: [], stale: false, estimated: false });
const rows = assetRows({
  assets: [asset("a"), asset("b"), asset("c"), asset("cash", "cash")],
  positions: [
    position("a", 10, 20),
    position("a", 10, 20, { strategyId: "s2" }),
    position("b", 30, 20),
    position("c", 0, 0, { quantity: 0, boughtUsd: 8, realizedUsd: 1 }),
    position("cash", 20, 20),
  ],
});

describe("the portfolio's rows", () => {
  it("one row per asset with its share, average and present price", () => {
    expect(rows.map((r) => [r.asset.id, r.share, r.avgUsd, r.priceUsd, r.pnlUsd])).toEqual([
      ["a", 50, 5, 10, 20],
      ["b", 25, 15, 10, -10],
      // All of it converted: nothing held, the gain stays.
      ["c", 0, null, null, 1],
      ["cash", 25, null, null, 0],
    ]);
  });

  it("sorts both ways and picks what moved the result", () => {
    expect(sortRows(rows, { key: "profit", desc: false }).map((r) => r.asset.id)).toEqual(["b", "cash", "c", "a"]);
    expect(movers(rows).map((r) => r.asset.id)).toEqual(["a", "c", "b"]);
    expect(movers(rows, 1).map((r) => r.asset.id)).toEqual(["a", "b"]);
  });

  it("writes the sign out, and none on a figure that shows as zero", () => {
    expect([signedUsd(1.5), signedUsd(-0.4), signedUsd(0.001), signedUsd(-0.004)]).toEqual(["+$1.50", "−$0.40", "$0.00", "$0.00"]);
  });

  it("a range keeps the day it starts from", () => {
    const series: PortfolioPoint[] = Array.from({ length: 40 }, (_, i) => ({ day: `d${i}`, valueUsd: i, investedUsd: 0, costUsd: 0, quantity: 1 }));
    expect(inRange(series, "7").map((p) => p.day)).toEqual(["d32", "d33", "d34", "d35", "d36", "d37", "d38", "d39"]);
    expect(inRange(series, "90")).toHaveLength(40);
    expect(inRange(series, "all")).toHaveLength(40);
  });

  it("an asset's days: price, average paid, and one dot for the buys of a day", () => {
    const point = (day: string, quantity: number, costUsd: number, valueUsd: number) => ({ day, quantity, costUsd, valueUsd, investedUsd: costUsd });
    const buy = (at: string, usd: number, quantity: number) => ({ at, usd, quantity, strategyId: "s1", chain: "bsc" as const, priceUsd: usd / quantity });
    expect(
      pricePoints({
        assetId: "a",
        series: [point("2026-12-01", 3, 30, 36), point("2026-12-02", 3, 30, 33), point("2026-12-03", 0, 0, 0)],
        buys: [buy("2026-12-01T01:00:00Z", 10, 2), buy("2026-12-01T09:00:00Z", 20, 1)],
      }),
    ).toEqual([
      { day: "2026-12-01", price: 12, average: 10, paid: 10, spent: 30 },
      { day: "2026-12-02", price: 11, average: 10, paid: null, spent: 0 },
      { day: "2026-12-03", price: null, average: null, paid: null, spent: 0 },
    ]);
  });
});
