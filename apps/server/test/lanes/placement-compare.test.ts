import {
  basketLiquidityAdvice,
  comparePlacements,
  DEFAULT_PLACEMENT_RULES,
  liquidityProfile,
  measurementCovers,
  ownSizeUsd,
  placementQuote,
  placementReason,
  rankPlacements,
  type ChainKey,
  type PlacementCandidate,
  type PlacementContext,
  type PlacementFacts,
  type Tradability,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";

const NOW = "2026-12-21T20:30:00.000Z"; // Monday, US session open
type Size = Tradability["sizes"][number];

/** One measured size: a cost (one way, %) that fills, or a status that doesn't. */
function size(usd: number, result: number | string, over: Partial<Size> = {}): Size {
  const cost = typeof result === "number" ? result : null;
  const way = { source: "uniswap-v3", router: null, executable: true, amountOut: "1000", priceImpactBps: cost === null ? null : cost * 100, error: null };
  return {
    usd,
    amountIn: "1",
    status: cost === null ? (result as Size["status"]) : "TRADABLE",
    reason: null,
    buy: cost === null ? null : way,
    sell: null,
    alternatives: [],
    roundTripCostPct: cost === null ? null : cost * 2,
    referenceDeviationPct: null,
    ...over,
  };
}
const measured = (sizes: Size[], over: Partial<Tradability> = {}): Tradability => ({
  chain: "ethereum",
  token: "0xt",
  symbol: "T",
  quoteAsset: "0xusdc",
  checkedAt: NOW,
  sizes,
  maxTradableUsd: null,
  status: sizes[0]?.status ?? "UNKNOWN",
  ...over,
});

interface Case extends Partial<PlacementCandidate> {
  t: Tradability | null;
  facts?: Partial<PlacementFacts>;
}
function compare(cases: Partial<Record<ChainKey, Case>>, over: Partial<PlacementContext> = {}) {
  const ctx: PlacementContext = {
    buyUsd: 100,
    maxFeePct: 2,
    now: NOW,
    rules: DEFAULT_PLACEMENT_RULES,
    networkFeeUsd: { solana: 0.001, bsc: 0.01, ethereum: 0.05 },
    fundingPct: { solana: 0, bsc: 0, ethereum: 0 },
    ...over,
  };
  const list = Object.entries(cases) as [ChainKey, Case][];
  const ranked = rankPlacements(
    list.map(([chain, { t, facts: _facts, ...c }]) => ({
      chain,
      address: `${chain}-t`,
      symbol: "T",
      issuer: null,
      kind: "crypto",
      verified: true,
      native: null,
      halted: false,
      chainEnabled: true,
      liquidityUsd: 1_000_000,
      quote: placementQuote(t, ctx.buyUsd),
      ...c,
    })),
    ctx,
  );
  const out = comparePlacements(ranked, ctx, ({ chain }) => {
    const c = cases[chain]!;
    return { tradability: c.t, native: c.native ?? null, stock: null, poolsUsd: 1_000_000, queued: false, position: null, ...c.facts };
  });
  return { all: out, on: (chain: ChainKey) => out.find((o) => o.chain === chain)! };
}

describe("a size above the buy that doesn't fit", () => {
  // SPYon on BNB Chain, 2026-12-21: $100 fills at 1.1%, $1,000 at 64%.
  const thin = measured([size(10, 0.3), size(100, 0.6), size(1000, "EXCESSIVE_PRICE_IMPACT")]);

  it("is not a failure of a smaller buy: that buy isn't measured yet", () => {
    const { on } = compare({ ethereum: { t: thin } }, { buyUsd: 150 });
    expect(on("ethereum")).toMatchObject({ eligible: null, state: "unmeasured", why: { code: "not_measured" } });
    expect(measurementCovers(thin, 150)).toBe(false);
    expect(liquidityProfile("ethereum", "0xt", thin, { now: NOW, buyUsd: 150 }).grade).toBe("unknown");
    const profile = liquidityProfile("ethereum", "0xt", thin, { now: NOW });
    expect(basketLiquidityAdvice([{ token: "0xt", weightBps: 10_000 }], new Map([["0xt", profile]]), 150, () => null)[0]?.code).toBe("unmeasured");
  });

  it("nor is one that fills over the cost limit", () => {
    const dear = measured([size(100, 0.6), size(1000, 2.4)]);
    expect(compare({ ethereum: { t: dear } }, { buyUsd: 150 }).on("ethereum")).toMatchObject({ eligible: null, state: "unmeasured" });
    expect(measurementCovers(dear, 150)).toBe(false);
  });

  it("shows no cost for a buy no quote proves, whether the quote is above it or below", () => {
    const none = { impact: null, total: null };
    const dear = measured([size(100, 0.6), size(1000, 1.8, { referenceDeviationPct: 2 })]);
    const above = compare({ ethereum: { t: dear, facts: { stock: { provider: "xstocks", multiplier: 1 } } } }, { buyUsd: 150 }).on("ethereum");
    expect(above).toMatchObject({ eligible: null, costPct: none, premiumPct: null });
    expect(liquidityProfile("ethereum", "0xt", dear, { now: NOW, buyUsd: 150 }).buyCostPct).toBeNull();
    const below = compare({ ethereum: { t: measured([size(10, 0.3), size(100, 0.6)]) } }, { buyUsd: 150 }).on("ethereum");
    expect(below).toMatchObject({ eligible: null, costPct: none });
    // Proof of a failure is not the buy's price either: the reason carries its figure.
    const failed = compare({ ethereum: { t: measured([size(100, 2), size(1000, "NO_BUY_ROUTE")]) } }, { buyUsd: 150 }).on("ethereum");
    expect(failed).toMatchObject({ eligible: false, costPct: none, why: { code: "costly", pct: 2 } });
    // A larger size that fits is a ceiling for this buy: its cost stands.
    expect(compare({ ethereum: { t: measured([size(1000, 0.4)]) } }, { buyUsd: 150 }).on("ethereum").costPct.impact).toBe(0.4);
  });

  it("covers a buy by the limit it is asked with", () => {
    const t = measured([size(100, 0.2), size(1000, 1)]);
    expect(measurementCovers(t, 150)).toBe(true);
    expect(measurementCovers(t, 150, 0.5)).toBe(false);
  });

  it("measured at the buy's own size, it fails or passes for good", () => {
    const own = (r: number | string) => measured([size(100, 0.6), size(150, r), size(1000, "NO_BUY_ROUTE")]);
    expect(compare({ ethereum: { t: own("EXCESSIVE_PRICE_IMPACT") } }, { buyUsd: 150 }).on("ethereum").why).toMatchObject({ code: "too_large", usd: 100 });
    expect(compare({ ethereum: { t: own(0.8) } }, { buyUsd: 150 }).on("ethereum").state).toBe("best");
    expect(measurementCovers(own("EXCESSIVE_PRICE_IMPACT"), 150)).toBe(true);
    // A smaller size over the limit is proof enough: no larger one is asked about.
    const dearBelow = measured([size(100, 2), size(1000, "NO_BUY_ROUTE")]);
    expect(compare({ ethereum: { t: dearBelow } }, { buyUsd: 150 }).on("ethereum")).toMatchObject({ state: "fails", why: { code: "costly", pct: 2 } });
    expect(measurementCovers(dearBelow, 150)).toBe(true);
    // The ladder stopped below the buy: nothing larger fills either.
    expect(measurementCovers(measured([size(100, "NO_BUY_ROUTE")]), 150)).toBe(true);
  });

  it("own sizes are rounded up to two digits, so a basket's drifting buys share a measurement", () => {
    expect([1, 25, 100, 120.5, 121.2, 999, 1234].map(ownSizeUsd)).toEqual([1, 25, 100, 130, 130, 1000, 1300]);
    expect(ownSizeUsd(12.34)).toBe(13);
    const at130 = measured([size(100, 0.6), size(130, "NO_BUY_ROUTE")]);
    expect(measurementCovers(at130, 120.5)).toBe(true);
  });
});

describe("comparePlacements", () => {
  it("one best, the others fine, each with how far it stays comfortable", () => {
    const { all, on } = compare({
      solana: { t: measured([size(10, 0.02), size(100, 0.02), size(1000, 0.03)]) },
      bsc: { t: measured([size(10, 0.1), size(100, 0.1), size(1000, 0.9)]) },
    });
    expect(all.map((o) => [o.chain, o.state])).toEqual([
      ["solana", "best"],
      ["bsc", "fine"],
    ]);
    expect(on("solana")).toMatchObject({ comfortableUsd: 1000, comfortableAtMax: true, why: null });
    expect(on("bsc")).toMatchObject({ comfortableUsd: 100, comfortableAtMax: false, why: null });
  });

  it("says the one reason an option fails", () => {
    const ok = measured([size(100, 0.1)]);
    const why = (c: Case, over: Partial<PlacementContext> = {}) => compare({ ethereum: c }, over).on("ethereum").why;
    expect(why({ t: ok, verified: false })?.code).toBe("unverified");
    expect(why({ t: ok, halted: true })?.code).toBe("halted");
    expect(why({ t: ok, chainEnabled: false })?.code).toBe("chain_off");
    expect(why({ t: ok, native: false })?.code).toBe("bridged");
    expect(why({ t: ok }, { fundingPct: { ethereum: null } })?.code).toBe("unreachable");
    expect(why({ t: measured([size(100, "NO_BUY_ROUTE")]) })).toMatchObject({ code: "no_market", usd: null });
    expect(why({ t: measured([size(100, "NO_SELL_ROUTE")]) })?.code).toBe("no_sale_back");
    expect(why({ t: measured([size(100, 1.8)]) })).toMatchObject({ code: "costly", pct: 1.8 });
    expect(why({ t: ok, liquidityUsd: 3_000, facts: { poolsUsd: 3_000 } })).toMatchObject({ code: "small_pools", usd: 3_000 });
    expect(why({ t: ok }, { buyUsd: 5, networkFeeUsd: { ethereum: 0.15 } })).toMatchObject({ code: "network_fee", usd: 7.5 });
  });

  it("says why an option can't be told yet, and shows no number for it", () => {
    const why = (c: Case, over: Partial<PlacementContext> = {}) => compare({ ethereum: c }, over).on("ethereum");
    expect(why({ t: null, facts: { queued: true, position: 3 } })).toMatchObject({
      state: "unmeasured",
      why: { code: "not_measured" },
      comfortableUsd: null,
      queued: true,
      position: 3,
    });
    expect(why({ t: measured([size(100, 0.1)], { checkedAt: "2026-12-19T00:00:00.000Z" }) })).toMatchObject({
      why: { code: "outdated" },
      comfortableUsd: null,
    });
    expect(why({ t: measured([size(100, "MARKET_CLOSED")]) }).why?.code).toBe("market_closed");
    expect(why({ t: measured([size(100, "REFERENCE_PRICE_UNAVAILABLE")]) }).why?.code).toBe("no_share_price");
    expect(why({ t: measured([size(100, "PROVIDER_UNAVAILABLE")]) }).why?.code).toBe("venue_down");
    expect(why({ t: measured([size(100, 0.1)]), liquidityUsd: null, facts: { poolsUsd: null } }).why?.code).toBe("pools_unknown");
    expect(why({ t: measured([size(100, 0.1)]) }, { networkFeeUsd: { ethereum: null } }).why?.code).toBe("fee_unknown");
  });

  it("a stock quoted without a share price: not recommended, with the reason and what it would cost", () => {
    const night = (status: Size["status"], cost = 0.4) => ({ ...size(100, cost), status });
    for (const [status, code] of [
      ["MARKET_CLOSED", "market_closed"],
      ["REFERENCE_PRICE_UNAVAILABLE", "no_share_price"],
    ] as const) {
      const o = compare({ ethereum: { t: measured([night(status)]) } }).on("ethereum");
      expect(o, status).toMatchObject({ state: "unmeasured", eligible: null, recommended: false, why: { code }, costPct: { impact: 0.4, total: 0.45 } });
      expect(placementReason([o]), status).toMatch(status === "MARKET_CLOSED" ? /while the market is closed/ : /no current share price/);
    }
    // Too dear is too dear at any hour.
    expect(compare({ ethereum: { t: measured([night("MARKET_CLOSED", 4)]) } }).on("ethereum")).toMatchObject({ state: "fails", why: { code: "costly" } });
  });

  it("names a venue that is off here and would pay more", () => {
    const off = (amountOut: string) => [{ source: "jupiter-order", router: "jupiterz", executable: false, amountOut, priceImpactBps: 0, error: null }];
    const at = (s: Size) => compare({ solana: { t: measured([s]) } }).on("solana").betterVenue;
    expect(at(size(100, 0.1, { alternatives: off("1020") }))).toEqual({ venue: "jupiter-order", gainPct: 2 });
    expect(at(size(100, 0.1, { alternatives: off("1003") }))).toBeNull();
    expect(at(size(100, "NO_BUY_ROUTE", { alternatives: off("1020") }))).toEqual({ venue: "jupiter-order", gainPct: null });
  });

  it("names a price-only venue after one that can be turned on, and it changes neither the state nor the cost", () => {
    const quote = (source: string, amountOut: string) => ({ source, router: null, executable: false, amountOut, priceImpactBps: null, error: null });
    const on = (s: Size) => compare({ solana: { t: measured([s]) } }).on("solana");
    const cow = { ...quote("cow", "1100"), verified: false };
    const with_ = (...alternatives: Size["alternatives"]) => size(100, 0.1, { alternatives });
    expect(on(with_(cow)).betterVenue).toEqual({ venue: "cow", gainPct: 10 });
    expect(on(with_(cow, quote("kyberswap", "1020"))).betterVenue).toEqual({ venue: "kyberswap", gainPct: 2 });
    // The other one has to be worth naming itself.
    expect(on(with_(cow, quote("kyberswap", "1001"))).betterVenue).toEqual({ venue: "cow", gainPct: 10 });
    const { betterVenue: _shown, ...beside } = on(with_(cow));
    const { betterVenue: _none, ...alone } = on(with_());
    expect(beside).toEqual(alone);
    // A token only it quotes is still a token without a market.
    expect(on(size(100, "NO_BUY_ROUTE", { alternatives: [cow] }))).toMatchObject({
      state: "fails",
      eligible: false,
      recommended: false,
      betterVenue: { venue: "cow" },
    });
  });

  it("shows a premium only where a token is a known number of shares, with the session it was measured in", () => {
    const t = measured([size(100, 0.1, { referenceDeviationPct: 1.35 })]);
    const at = (provider: string, multiplier: number | null) => compare({ ethereum: { t, facts: { stock: { provider, multiplier } } } }).on("ethereum");
    expect(at("xstocks", 1)).toMatchObject({ premiumPct: 1.35, session: "open" });
    // Ondo's 1.35% is the dividends SPYon gathered, not a premium.
    expect(at("ondo", null).premiumPct).toBeNull();
    expect(at("bstocks", 1.004).premiumPct).toBeNull();
    expect(compare({ ethereum: { t } }).on("ethereum")).toMatchObject({ premiumPct: null, session: null });
  });
});
