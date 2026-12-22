import { basketLiquidityAdvice, liquidityCapUsd, liquidityProfile, type LiquidityProfile, type Tradability } from "@diversify/shared";
import { describe, expect, it } from "vitest";

const NOW = "2026-12-17T22:00:00.000Z";
type Size = Tradability["sizes"][number];
const size = (usd: number, roundTripCostPct: number | null, status: Size["status"] = "TRADABLE", source = "jupiter-metis"): Size => ({
  usd,
  amountIn: String(usd * 1_000_000),
  status,
  reason: null,
  buy:
    status === "TRADABLE" || status === "TRADABLE_WITH_LIMITS"
      ? { source, router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null }
      : null,
  sell: null,
  alternatives: [],
  roundTripCostPct,
  referenceDeviationPct: null,
});
const assessed = (sizes: Size[], checkedAt = NOW): Tradability => ({
  chain: "solana",
  token: "T",
  symbol: "T",
  quoteAsset: "usdc",
  checkedAt,
  sizes,
  maxTradableUsd: null,
  status: sizes[0]?.status ?? "UNKNOWN",
});

describe("liquidityProfile", () => {
  it("deep: cheap at the buy and comfortable to ten times it (NVDAx on Solana, measured 2026-12-17)", () => {
    const p = liquidityProfile("solana", "T", assessed([size(10, 0.012), size(100, 0.01), size(1_000, 0.04), size(10_000, 0.088)]), { now: NOW, buyUsd: 100 });
    expect(p).toMatchObject({ grade: "deep", comfortableUsd: 10_000, limitUsd: 10_000, testedUpToUsd: 10_000, buyCostPct: 0.005 });
  });

  it("a gap ends the comfortable size: a failing $100 isn't hidden by a passing $1k", () => {
    const p = liquidityProfile("solana", "T", assessed([size(10, 0.2), size(100, 3.4), size(1_000, 0.4)]), { now: NOW, buyUsd: 10 });
    expect(p.comfortableUsd).toBe(10);
    expect(p.limitUsd).toBe(10);
  });

  it("thin, none, closed and unknown", () => {
    const ladder = [size(10, 1.6), size(100, 3.6), size(1_000, 7.2)];
    expect(liquidityProfile("ethereum", "T", assessed(ladder), { now: NOW, buyUsd: 10 }).grade).toBe("thin");
    expect(liquidityProfile("ethereum", "T", assessed(ladder), { now: NOW, buyUsd: 1_000 }).grade).toBe("none");
    expect(liquidityProfile("solana", "T", assessed([size(10, null, "MARKET_CLOSED")]), { now: NOW }).grade).toBe("closed");
    expect(liquidityProfile("solana", "T", null, { now: NOW }).grade).toBe("unknown");
    // Above the largest measured size nothing is claimed.
    expect(liquidityProfile("solana", "T", assessed([size(10, 0.1)]), { now: NOW, buyUsd: 500 }).grade).toBe("unknown");
  });

  it("an old measurement is shown but not graded", () => {
    const p = liquidityProfile("solana", "T", assessed([size(100, 0.1)], "2026-12-15T00:00:00.000Z"), { now: NOW });
    expect(p).toMatchObject({ stale: true, grade: "unknown" });
    expect(p.steps).toHaveLength(1);
  });

  it("notices a market maker", () => {
    expect(liquidityProfile("solana", "T", assessed([size(100, 0.1, "TRADABLE", "jupiter-order")]), { now: NOW }).marketMaker).toBe(true);
  });
});

describe("basketLiquidityAdvice", () => {
  const profile = (steps: [number, number | null][]): LiquidityProfile =>
    liquidityProfile("solana", "T", assessed(steps.map(([usd, rt]) => size(usd, rt, rt === null ? "EXCESSIVE_PRICE_IMPACT" : "TRADABLE"))), { now: NOW });
  const profiles = new Map([
    [
      "deep",
      profile([
        [10, 0.01],
        [100, 0.01],
        [1_000, 0.04],
        [10_000, 0.09],
      ]),
    ],
    [
      "midsize",
      profile([
        [10, 0.1],
        [100, 0.4],
        [1_000, 2.4],
        [10_000, null],
      ]),
    ],
    [
      "thin",
      profile([
        [10, 1],
        [100, 6],
        [1_000, null],
      ]),
    ],
  ]);
  const noFee = () => null;

  it("says nothing where a buy is comfortable", () => {
    expect(basketLiquidityAdvice([{ token: "deep", weightBps: 5_000 }], profiles, 1_000, noFee)).toEqual([]);
  });

  it("names the comfortable size when a buy is bigger, and the limit when it can't fill", () => {
    const advice = basketLiquidityAdvice(
      [
        { token: "midsize", weightBps: 5_000 },
        { token: "thin", weightBps: 5_000 },
      ],
      profiles,
      1_000,
      noFee,
    );
    expect(advice).toEqual([
      { token: "midsize", code: "above_comfortable", buyUsd: 500, boundUsd: 100 },
      { token: "thin", code: "above_limit", buyUsd: 500, boundUsd: 10 },
    ]);
  });

  it("a buy too small for the network fee asks for fewer, larger buys first", () => {
    expect(basketLiquidityAdvice([{ token: "deep", weightBps: 1_000 }], profiles, 20, () => 7.5)).toEqual([
      { token: "deep", code: "below_fee_minimum", buyUsd: 2, boundUsd: 8 },
    ]);
  });

  it("an unmeasured token says so", () => {
    expect(basketLiquidityAdvice([{ token: "new", weightBps: 10_000 }], profiles, 100, noFee)).toEqual([
      { token: "new", code: "unmeasured", buyUsd: 100, boundUsd: null },
    ]);
  });
});

describe("liquidityCapUsd", () => {
  const thin = assessed([size(10, 0.4), size(100, 2.4), size(1_000, 15.6), size(10_000, null, "INSUFFICIENT_LIQUIDITY")]);

  it("cuts a buy the token can't take to the largest smaller size within the limit", () => {
    expect(liquidityCapUsd(thin, 1_000, 5, NOW)).toBe(100);
    expect(liquidityCapUsd(thin, 600, 5, NOW)).toBe(100);
    expect(liquidityCapUsd(thin, 600, 1, NOW)).toBe(10);
    // A size that doesn't fill at all counts as failing; above the ladder the largest failing size decides.
    expect(liquidityCapUsd(thin, 50_000, 10, NOW)).toBe(1_000);
  });

  it("reads a size over the assessment's own 3% threshold by its cost, against the strategy's limit", () => {
    const over = { ...size(1_000, 8), status: "EXCESSIVE_PRICE_IMPACT" as const };
    const t = assessed([size(10, 0.4), size(100, 2.4), over]);
    // 4% one way at $1k: under a 5% limit nothing is cut; under 3% the buy is cut to $100.
    expect(liquidityCapUsd(t, 1_000, 5, NOW)).toBeNull();
    expect(liquidityCapUsd(t, 1_000, 3, NOW)).toBe(100);
  });

  it("cuts nothing when the size covering the buy passes, or above a ladder that passes everywhere", () => {
    expect(liquidityCapUsd(thin, 80, 5, NOW)).toBeNull();
    const deep = assessed([size(10, 0.01), size(100, 0.01), size(1_000, 0.04), size(10_000, 0.09)]);
    expect(liquidityCapUsd(deep, 50_000, 5, NOW)).toBeNull();
  });

  it("never cuts on a guess: no measurement, an old one, a venue that didn't answer, or nothing smaller that passes", () => {
    expect(liquidityCapUsd(null, 1_000, 5, NOW)).toBeNull();
    expect(liquidityCapUsd(thin, 1_000, 5, "2026-12-19T22:00:00.000Z")).toBeNull();
    const outage = assessed([size(10, 0.2), size(100, 0.3), size(1_000, null, "PROVIDER_UNAVAILABLE")]);
    expect(liquidityCapUsd(outage, 1_000, 5, NOW)).toBeNull();
    expect(liquidityCapUsd(assessed([size(10, 12), size(100, 18)]), 100, 5, NOW)).toBeNull();
  });
});

describe("a stock quoted without a current share price", () => {
  /** Quoted both ways, its status replaced because nothing says what the share costs now. */
  const night = (usd: number, cost: number, status: Size["status"] = "MARKET_CLOSED"): Size => ({ ...size(usd, cost), status });

  it("keeps its profile: what it costs at each size was quoted", () => {
    for (const status of ["MARKET_CLOSED", "REFERENCE_PRICE_UNAVAILABLE"] as const) {
      const t = assessed([night(10, 0.1, status), night(100, 0.2, status)]);
      const p = liquidityProfile("solana", "T", t, { now: NOW, buyUsd: 10, stock: true });
      expect(p, status).toMatchObject({ grade: "deep", comfortableUsd: 100, buyCostPct: 0.05, session: "closed" });
    }
  });

  it("is still cut to its measured depth (ADR 0004)", () => {
    expect(liquidityCapUsd(assessed([night(10, 0.4), night(100, 2.4), night(1_000, 15.6)]), 1_000, 5, NOW)).toBe(100);
  });

  it("a venue that is shut itself quotes nothing: still closed", () => {
    expect(liquidityProfile("solana", "T", assessed([size(10, null, "MARKET_CLOSED")]), { now: NOW, buyUsd: 10 }).grade).toBe("closed");
  });
});

describe("transient statuses are not 'no liquidity'", () => {
  it("grades a size the venue didn't answer as unknown, and a token that can't fill as none", () => {
    expect(liquidityProfile("solana", "T", assessed([size(10, 0.1), size(100, null, "PROVIDER_UNAVAILABLE")]), { now: NOW, buyUsd: 100 }).grade).toBe(
      "unknown",
    );
    expect(liquidityProfile("solana", "T", assessed([size(10, 0.1), size(100, null, "INSUFFICIENT_LIQUIDITY")]), { now: NOW, buyUsd: 100 }).grade).toBe("none");
  });

  it("advice calls a row whose size wasn't answered unmeasured, not over the limit", () => {
    const p = liquidityProfile("solana", "T", assessed([size(10, 0.1), size(100, null, "STALE_DATA")]), { now: NOW, buyUsd: 100 });
    expect(basketLiquidityAdvice([{ token: "T", weightBps: 10_000 }], new Map([["T", p]]), 100, () => null)).toEqual([
      { token: "T", code: "unmeasured", buyUsd: 100, boundUsd: null },
    ]);
  });
});
