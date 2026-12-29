import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLACEMENT_RULES,
  liquidityProfile,
  measurementCovers,
  placementQuote,
  quotesBuy,
  rankPlacements,
  softAllowanceUsd,
  softLimitPct,
  type PlacementCandidate,
  type PlacementContext,
  type Token,
  type Tradability,
} from "@diversify/shared";
import type { SwapQuote } from "../src/chains/types.ts";
import { checkFee, checkQuote } from "../src/engine/buy-checks.ts";

// ADR 0034: a percent limit may be passed while the part above it costs at most a cent, by at most half of the limit.

describe("softLimitPct", () => {
  it("half more on a few cents, a cent more on a few dollars, next to nothing on a large buy", () => {
    expect(softLimitPct(3, 0.3)).toBe(4.5);
    expect(softLimitPct(3, 1)).toBe(4);
    expect(softLimitPct(1.5, 5)).toBeCloseTo(1.7, 10);
    expect(softLimitPct(3, 10)).toBeCloseTo(3.1, 10);
    expect(softLimitPct(3, 10_000)).toBeCloseTo(3.0001, 10);
  });

  it("a buy whose value isn't known, or is nothing, gets the plain limit", () => {
    for (const usd of [null, 0, -1, Number.NaN]) expect(softLimitPct(3, usd)).toBe(3);
  });

  it("whatever the limit and the buy, the slack is at most a cent and at most half of the limit", () => {
    for (const limit of [0.05, 0.5, 1, 1.5, 3, 10, 50])
      for (let usd = 0.01; usd < 100_000; usd *= 1.7) {
        const over = softLimitPct(limit, usd) - limit;
        expect(over).toBeGreaterThan(0);
        expect((over / 100) * usd).toBeLessThanOrEqual(0.01 + 1e-9);
        expect(over).toBeLessThanOrEqual(limit / 2 + 1e-9);
        expect(softAllowanceUsd((limit / 100) * usd)).toBeCloseTo((softLimitPct(limit, usd) / 100) * usd, 9);
      }
  });
});

/** A quote that pays `outUsd` by our own prices for `inUsd`. */
const quote = (over: Partial<SwapQuote> = {}): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: "in",
  assetOut: "out",
  amountIn: 1n,
  expectedOut: 100_000_000n,
  minOut: 99_000_000n,
  priceImpactBps: 10,
  route: "in → out",
  liquidityUsd: 40_000,
  gasEstimate: null,
  payload: null,
  quotedAt: Date.now(),
  ...over,
});
const priced = (inUsd: number, outUsd: number, refUsd = 1) =>
  ({
    prices: { limitValueUsd: async (_c: string, asset: string) => (asset === "in" ? inUsd : outUsd), inConflict: () => false },
    catalog: { stockReference: async () => ({ priceUsd: refUsd, unitsPerToken: 1 }), referenceFailure: () => null },
  }) as never;
const check = (usdIn: number | null, outUsd: number, q: Partial<SwapQuote>, smallChange = true) =>
  checkQuote(priced(usdIn ?? 1, outUsd), {
    chain: "solana",
    quote: quote(q),
    usdIn,
    token: null,
    strategy: null,
    maxImpactBps: 300,
    minLiquidityUsd: null,
    ...(smallChange ? { smallChange } : {}),
  });

describe("an automatic buy's quote", () => {
  it("lets the impact of 3.61% on $0.15 through (ASMLon, refused for $0.001 until 2026-12-28), and still refuses it on $5", async () => {
    expect((await check(0.15, 0.149, { priceImpactBps: 361 })).ok).toBe(true);
    // A refusal names the owner's limit, not the one with the small change.
    expect(await check(5, 4.9, { priceImpactBps: 361 })).toMatchObject({ ok: false, code: "price_impact", limitHit: { measured: 3.61, limit: 3 } });
  });

  it.each([
    ["ASMLx, $0.23 for $1.34", 1.34, 0.23],
    ["Vx, 11% under on $0.44", 0.44, 0.3916],
    ["Vx, 6.7% under on $0.15", 0.15, 0.14],
    ["98.39% gone", 0.3, 0.0048],
  ])("refuses a price that is really off: %s", async (_what, inUsd, outUsd) => {
    expect(await check(inUsd, outUsd, { dex: "jupiter" })).toMatchObject({ ok: false, code: "independent_price", limitHit: { limit: 3 } });
  });

  it("refuses an impact of 98.39% and 99.53% at any size", async () => {
    for (const priceImpactBps of [9_839, 9_953]) for (const usdIn of [0.05, 0.3, 5]) expect((await check(usdIn, usdIn, { priceImpactBps })).ok).toBe(false);
  });

  it("our own price: 4% under on $0.30 passes, 5% doesn't; an on-chain quote keeps its own room on top", async () => {
    expect((await check(0.3, 0.288, { dex: "jupiter" })).ok).toBe(true);
    expect((await check(0.3, 0.285, { dex: "jupiter" })).ok).toBe(false);
    // 3% + half of it + 1% for our price's age: 5.4% under passes, 5.6% doesn't.
    expect((await check(0.3, 0.3 * 0.946, {})).ok).toBe(true);
    expect((await check(0.3, 0.3 * 0.944, {})).ok).toBe(false);
  });

  it("any other buy, and one whose value isn't known, is held to the limit as it is", async () => {
    expect((await check(0.15, 0.149, { priceImpactBps: 301 }, false)).ok).toBe(false);
    expect((await check(null, 1, { priceImpactBps: 301 })).ok).toBe(false);
  });

  it("the premium over the share price gets no small change", async () => {
    const token = { address: "out", decimals: 8, assetClass: "stock", stock: { ticker: "IBM", halted: false } } as unknown as Token;
    // One share's worth of tokens for $0.3009, at a share price of $0.30: 0.3% over a limit of 0.25%.
    const v = await checkQuote(priced(0.3009, 0.3009, 0.3), {
      chain: "solana",
      quote: quote(),
      usdIn: 0.3009,
      token,
      strategy: null,
      maxImpactBps: 300,
      minLiquidityUsd: null,
      maxPremiumPct: 0.25,
      smallChange: true,
    });
    expect(v).toMatchObject({ ok: false, code: "premium" });
  });
});

describe("an automatic buy's network fee", () => {
  const fee = (feeUsd: number, over: Partial<Parameters<typeof checkFee>[1]> = {}) =>
    checkFee({ prices: { valueUsd: async () => feeUsd } } as never, {
      chain: "solana",
      driver: { estimateSwapFee: async () => 1n } as never,
      level: "economy",
      assetIn: "in",
      vault: false,
      maxFeePct: 1,
      usdIn: 0.15,
      smallChange: true,
      ...over,
    });

  it("lets 1.13% of $0.15 through against 1%, and refuses 1.6%", async () => {
    expect((await fee(0.0017)).ok).toBe(true);
    expect(await fee(0.0024)).toMatchObject({ ok: false, code: "fee_limit", limitHit: { measured: 1.6, limit: 1 } });
    expect((await fee(0.0017, { smallChange: false })).ok).toBe(false);
  });

  it("a cent at most on a larger buy", async () => {
    expect((await fee(0.109, { usdIn: 10 })).ok).toBe(true);
    expect((await fee(0.111, { usdIn: 10 })).ok).toBe(false);
  });

  it("a share of a batch's budget has the same slack, and a fee nobody can read none", async () => {
    expect((await fee(0.0059, { allowanceUsd: 0.004 })).ok).toBe(true);
    expect((await fee(0.0061, { allowanceUsd: 0.004 })).ok).toBe(false);
    expect(await fee(null as never)).toMatchObject({ ok: false, code: "fee_unknown" });
  });
});

// ---------- placement ----------

const NOW = "2026-12-28T23:05:00.000Z";
const ctx = (buyUsd: number, over: Partial<PlacementContext> = {}): PlacementContext => ({
  buyUsd,
  maxFeePct: 10,
  now: NOW,
  rules: DEFAULT_PLACEMENT_RULES,
  networkFeeUsd: { solana: 0.00095, bsc: 0.0064 },
  fundingPct: { solana: 0, bsc: 0 },
  ...over,
});
const stock = (
  poolsUsd: number | null,
  oneWayCostPct: number,
  referenceDeviationPct: number | null,
  over: Partial<PlacementCandidate> = {},
): PlacementCandidate => ({
  chain: "solana",
  address: "Xs",
  symbol: "Xx",
  issuer: "xstocks",
  kind: "stock",
  verified: true,
  native: true,
  halted: false,
  chainEnabled: true,
  liquidityUsd: poolsUsd,
  poolsUsd,
  quote: { sizeUsd: 5, status: "TRADABLE", oneWayCostPct, venue: "jupiter-metis", checkedAt: NOW, referenceDeviationPct },
  ...over,
});
const rank = (c: PlacementCandidate, buyUsd = 5) => rankPlacements([c], ctx(buyUsd))[0]!;
const liquidity = (c: PlacementCandidate, buyUsd = 5) => rank(c, buyUsd).checks.find((x) => x.code === "liquidity");

describe("a thin pool at the share's own price", () => {
  it("passes the trust floor and says why", () => {
    const o = rank(stock(7_000, 0.6, 0.4));
    expect(o).toMatchObject({ eligible: true, recommended: true });
    expect(liquidity(stock(7_000, 0.6, 0.4))).toEqual({ code: "liquidity", ok: true, text: "Fills $5.00; pools $7k, at the share price" });
    expect(liquidity(stock(null, 0.6, -2.9))).toMatchObject({ ok: true, text: "Fills $5.00; pools not known, at the share price" });
  });

  it("a price off the share's by more than 3%, either way, does not vouch for it", () => {
    for (const off of [5.1, 3.01, -3.01]) expect(liquidity(stock(7_000, 0.6, off))).toMatchObject({ ok: false });
  });

  it("a coin, or a stock without a current share price, keeps the $50k floor", () => {
    expect(liquidity(stock(49_999, 0.1, null, { kind: "crypto" }))).toMatchObject({ ok: false, text: "Fills $5.00, but pools $50k: under the $50k floor" });
    expect(liquidity(stock(50_000, 0.1, null, { kind: "crypto" }))).toMatchObject({ ok: true });
    expect(liquidity(stock(null, 0.1, null))).toMatchObject({ ok: null });
    const shut = { sizeUsd: 5, status: "MARKET_CLOSED", oneWayCostPct: 0.1, venue: "jupiter-metis", checkedAt: NOW, referenceDeviationPct: 0.1 };
    expect(liquidity(stock(7_000, 0.1, 0.1, { quote: shut }))).toMatchObject({ ok: null });
  });

  it("vouches for nothing else: cost, a halt, an unverified address, a bridged copy, an old quote", () => {
    expect(rank(stock(7_000, 2.4, 0.4)).eligible).toBe(false);
    expect(rank(stock(7_000, 0.6, 0.4, { halted: true })).eligible).toBe(false);
    expect(rank(stock(7_000, 0.6, 0.4, { verified: false })).eligible).toBe(false);
    expect(rank(stock(7_000, 0.6, 0.4, { native: false })).eligible).toBe(false);
    const old = { ...stock(7_000, 0.6, 0.4).quote!, checkedAt: "2026-12-26T00:00:00.000Z" };
    expect(rank(stock(7_000, 0.6, 0.4, { quote: old })).eligible).toBe(null);
  });
});

// Live quotes of $1 on 2026-12-28 23:23 UTC (USDC to the token and back); pools as the catalog had them that evening (ASMLx: not noted).
describe("the live Titans baskets, as measured", () => {
  it.each([
    { symbol: "MUB", chain: "bsc" as const, pools: 24_000, cost: 0.26, off: 0.02, passes: true },
    { symbol: "TSMx", chain: "solana" as const, pools: 7_000, cost: 1.3, off: 0.07, passes: true },
    { symbol: "LLYx", chain: "solana" as const, pools: 246, cost: 0.78, off: 0.83, passes: true },
    { symbol: "Vx", chain: "solana" as const, pools: 723, cost: 1.05, off: 0.01, passes: true },
    { symbol: "ASMLx", chain: "solana" as const, pools: null, cost: 2.35, off: 4.9, passes: false },
  ])("$symbol: pools $$pools, $cost% one way, $off% off the share: $passes", ({ symbol, chain, pools, cost, off, passes }) => {
    const c = stock(pools, cost, off, { chain, symbol });
    c.quote = { ...c.quote!, sizeUsd: 1, venue: chain === "bsc" ? "pancake-v3" : "jupiter-metis" };
    expect(rank(c, 1).eligible).toBe(passes);
    // Without the share's price it is the pools alone, as before this decision.
    expect(rank({ ...c, quote: { ...c.quote, referenceDeviationPct: null } }, 1).eligible).toBe(false);
  });
});

describe("the cost limit at the buy's size", () => {
  const measured = (sizes: [number, number][]): Tradability =>
    ({
      chain: "solana",
      token: "Xs",
      symbol: "Xx",
      quoteAsset: "usdc",
      checkedAt: NOW,
      sizes: sizes.map(([usd, cost]) => ({
        usd,
        amountIn: "1",
        status: "TRADABLE",
        reason: null,
        buy: { source: "jupiter-metis", router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null },
        sell: null,
        alternatives: [],
        roundTripCostPct: cost * 2,
        referenceDeviationPct: 0,
      })),
      maxTradableUsd: 5,
      status: "TRADABLE",
    }) as Tradability;

  it("1.8% passes on a $0.50 buy and fails on a $10 one; the text says the limit it was held to", () => {
    expect(rank(stock(80_000, 1.8, 0), 0.5).eligible).toBe(true);
    const large = rank(stock(80_000, 1.8, 0, { quote: { ...stock(0, 1.8, 0).quote!, sizeUsd: 10 } }), 10);
    expect(large.checks.find((c) => c.code === "impact")).toMatchObject({ ok: false, text: "Impact and venue fees 1.8%, over 1.6%" });
  });

  it("the ranking, the quote it reads, the measuring queue and the liquidity grade agree at every size and cost", () => {
    for (const buyUsd of [0.1, 0.3, 0.7, 1, 3, 5, 10])
      for (let cost = 1.3; cost < 2.6; cost += 0.07) {
        const t = measured([[buyUsd, cost]]);
        const q = placementQuote(t, buyUsd)!;
        const fits = cost <= softLimitPct(1.5, buyUsd);
        const what = `${cost.toFixed(2)}% on $${buyUsd}`;
        expect(rank(stock(80_000, cost, 0, { quote: q }), buyUsd).checks.find((c) => c.code === "impact")?.ok, what).toBe(fits);
        expect(quotesBuy(q, buyUsd, 1.5), what).toBe(true);
        expect(measurementCovers(t, buyUsd), what).toBe(true);
        expect(liquidityProfile("solana", "Xs", t, { now: NOW, buyUsd }).grade, what).toBe(fits ? "thin" : "none");
      }
  });
});
