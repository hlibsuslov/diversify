import {
  DEFAULT_PLACEMENT_RULES,
  assetKindOf,
  bridgedByName,
  buyCostPct,
  commodityToken,
  fundingPctOf,
  laneRoutes,
  placementReason,
  rankPlacements,
  type PlacementCandidate,
  type PlacementContext,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";

const NOW = "2026-12-17T20:00:00.000Z";
const quote = (oneWayCostPct: number, venue = "jupiter-metis", sizeUsd = 100) => ({ sizeUsd, status: "TRADABLE", oneWayCostPct, venue, checkedAt: NOW });

// Pools as DexScreener showed them on 2026-12-17.
const nvda = {
  xSol: { chain: "solana", address: "Xsc9qvGR1e", symbol: "NVDAx", issuer: "xstocks", liquidityUsd: 3_938_432, quote: quote(0.3) },
  xEth: { chain: "ethereum", address: "0xc845b289", symbol: "NVDAx", issuer: "xstocks", liquidityUsd: 4_852, quote: quote(4, "uniswap-v3") },
  onEth: { chain: "ethereum", address: "0x2d1f7226", symbol: "NVDAon", issuer: "ondo", liquidityUsd: 2_546_097, quote: quote(0.2, "uniswap-v3") },
  onBsc: { chain: "bsc", address: "0xa9ee28c8", symbol: "NVDAon", issuer: "ondo", liquidityUsd: 2_234, quote: null },
} as const;

const cand = (c: Omit<PlacementCandidate, "kind" | "verified" | "native" | "halted" | "chainEnabled"> & Partial<PlacementCandidate>): PlacementCandidate => ({
  kind: "stock",
  verified: true,
  native: true,
  halted: false,
  chainEnabled: true,
  ...c,
});

function ctx(over: Partial<PlacementContext> = {}): PlacementContext {
  return {
    buyUsd: 50,
    maxFeePct: 2,
    now: NOW,
    rules: DEFAULT_PLACEMENT_RULES,
    networkFeeUsd: { solana: 0.001, bsc: 0.01, ethereum: 0.15 },
    fundingPct: { solana: 0, bsc: 0.2, ethereum: 0.3 },
    ...over,
  };
}

describe("asset kinds", () => {
  it("tells crypto, stocks, ETFs and pinned commodities apart", () => {
    expect(assetKindOf({ chain: "solana", address: "x", assetClass: "stock", stock: { ticker: "NVDA" } })).toBe("stock");
    expect(assetKindOf({ chain: "solana", address: "x", assetClass: "stock", stock: { ticker: "spy" } })).toBe("etf");
    expect(assetKindOf({ chain: "ethereum", address: "0x68749665FF8D2d112Fa859AA293F07A622782F38", assetClass: "crypto", stock: null })).toBe("commodity");
    // The same symbol at another address is not the commodity: it is whatever crypto it is.
    expect(assetKindOf({ chain: "bsc", address: "0x21caef8a", assetClass: "crypto", stock: null })).toBe("crypto");
  });
});

describe("rankPlacements", () => {
  it("money on Solana: NVDAx there wins; thin pools are refused whatever their price", () => {
    const options = rankPlacements(
      Object.values(nvda).map((c) => cand(c)),
      ctx(),
    );
    expect(options[0]).toMatchObject({ symbol: "NVDAx", chain: "solana", recommended: true, eligible: true });
    const thin = options.find((o) => o.chain === "ethereum" && o.issuer === "xstocks");
    expect(thin?.eligible).toBe(false);
    expect(thin?.checks.find((c) => c.code === "liquidity")).toMatchObject({ ok: false });
    expect(options.filter((o) => o.recommended)).toHaveLength(1);
    expect(placementReason(options)).toMatch(/^NVDAx \(xstocks\) on solana: about 0\.30% per buy/);
  });

  it("money on Ethereum: Ondo's token there wins over moving it to Solana", () => {
    const options = rankPlacements(
      Object.values(nvda).map((c) => cand(c)),
      ctx({ fundingPct: { solana: 0.6, bsc: 0.3, ethereum: 0 } }),
    );
    expect(options[0]).toMatchObject({ symbol: "NVDAon", chain: "ethereum", recommended: true });
    expect(options[0]?.costPct).toEqual({ impact: 0.2, network: 0.3, funding: 0, total: 0.5 });
  });

  it("a buy too small for a chain's network fee says the size that fits", () => {
    const options = rankPlacements([cand(nvda.onEth)], ctx({ buyUsd: 5 }));
    expect(options[0]?.eligible).toBe(false);
    expect(options[0]?.checks.find((c) => c.code === "network_fee")?.text).toMatch(/buys from \$7\.50 fit the 2\.0% limit/);
  });

  it("a market maker's quote stands in for pools (Ondo on Solana has none)", () => {
    const onSol = cand({ chain: "solana", address: "ondosol", symbol: "NVDAon", issuer: "ondo", liquidityUsd: null, quote: quote(0.1, "jupiterz") });
    const [o] = rankPlacements([onSol], ctx());
    expect(o?.checks.find((c) => c.code === "liquidity")).toEqual({ code: "liquidity", ok: true, text: "Fills $100.00; a market maker quotes it" });
    expect(o?.recommended).toBe(true);
  });

  it("gold: the issuer's token only; a look-alike and a bridged copy are refused", () => {
    const xaut = cand({
      kind: "commodity",
      chain: "ethereum",
      address: "0x68749665",
      symbol: "XAUt",
      issuer: "tether",
      liquidityUsd: 15_172_161,
      quote: quote(0.15, "uniswap-v3"),
    });
    const fake = cand({
      kind: "commodity",
      chain: "bsc",
      address: "0xfake",
      symbol: "XAUT",
      issuer: null,
      verified: false,
      liquidityUsd: 285_855,
      quote: quote(0.1),
    });
    const bridged = cand({
      kind: "commodity",
      chain: "bsc",
      address: "0x21caef8a",
      symbol: "XAUt",
      issuer: "tether",
      native: false,
      liquidityUsd: 1_351_890,
      quote: quote(0.1),
    });
    const options = rankPlacements([fake, bridged, xaut], ctx({ fundingPct: { bsc: 0, ethereum: 0.3 } }));
    expect(options[0]).toMatchObject({ symbol: "XAUt", chain: "ethereum", recommended: true });
    expect(options.find((o) => o.address === "0xfake")?.checks.find((c) => c.code === "verified")?.ok).toBe(false);
    expect(options.find((o) => o.address === "0x21caef8a")?.checks.find((c) => c.code === "native")?.ok).toBe(false);

    const allowed = rankPlacements([bridged, xaut], ctx({ fundingPct: { bsc: 0, ethereum: 0.3 }, rules: { ...DEFAULT_PLACEMENT_RULES, allowBridged: true } }));
    expect(allowed[0]).toMatchObject({ address: "0x21caef8a", recommended: true });
  });

  it("recommends nothing on missing or old data, and says to assess", () => {
    const old = cand({ ...nvda.xSol, quote: { ...quote(0.3), checkedAt: "2026-12-10T00:00:00.000Z" } });
    const never = cand({ ...nvda.onBsc });
    const options = rankPlacements([old, never], ctx());
    expect(options.every((o) => !o.recommended)).toBe(true);
    expect(old.quote && options.find((o) => o.chain === "solana")?.eligible).toBeNull();
    expect(placementReason(options)).toMatch(/assess/);
  });

  it("a venue that didn't answer, a closed market or missing data is 'not measured', never 'no liquidity'", () => {
    const at = (status: string) => cand({ ...nvda.xSol, quote: { ...quote(0.3), status } });
    for (const status of ["PROVIDER_UNAVAILABLE", "MARKET_CLOSED", "STALE_DATA", "UNKNOWN", "INSUFFICIENT_GAS"]) {
      const [o] = rankPlacements([at(status)], ctx());
      expect(o?.eligible, status).toBeNull();
      expect(o?.checks.find((c) => c.code === "liquidity")?.ok, status).toBeNull();
    }
    for (const status of ["INSUFFICIENT_LIQUIDITY", "EXCESSIVE_PRICE_IMPACT", "NO_BUY_ROUTE"]) {
      const [o] = rankPlacements([at(status)], ctx({ buyUsd: 100 }));
      expect(o?.eligible, status).toBe(false);
    }
  });

  it("a bridge's mark in a crypto token's name makes it a bridged copy; no mark proves nothing", () => {
    expect(bridgedByName("Binance-Peg Ethereum Token")).toBe(true);
    expect(bridgedByName("Uniswap (Wormhole)")).toBe(true);
    expect(bridgedByName("Bridged USDC (Polygon PoS Bridge)")).toBe(true);
    expect(bridgedByName("Binance Pegged ETH")).toBe(true);
    expect(bridgedByName("Wrapped Ether")).toBe(false);
    expect(bridgedByName("Chainlink")).toBe(false);
  });

  it("never recommends a chain the money can't reach", () => {
    const options = rankPlacements([cand(nvda.xSol)], ctx({ fundingPct: { solana: null } }));
    expect(options[0]).toMatchObject({ eligible: false, recommended: false });
  });
});

describe("fundingPctOf", () => {
  const routes = laneRoutes(() => true);
  it("is free where the money lands, and the cheapest route's share of a move elsewhere", () => {
    expect(fundingPctOf(routes, { chain: "solana", coin: "USDT" }, "solana", 50, 0.5)).toBe(0);
    const toBsc = fundingPctOf(routes, { chain: "solana", coin: "USDT" }, "bsc", 50, 0.5);
    expect(toBsc).toBeGreaterThan(0);
    expect(toBsc).toBeLessThanOrEqual(0.5);
    // A small buy moves at the route's minimum: at most the limit.
    expect(fundingPctOf(routes, { chain: "solana", coin: "USDT" }, "ethereum", 1, 0.5)).toBeLessThanOrEqual(0.5);
  });
});

describe("the liquidity rule after the 2026-12-17 research", () => {
  it("a proprietary AMM's fill counts: pools against majors above the floor, whatever their size against the buy", () => {
    // NVDAx on Solana routes through GoonFi V2 (not a market maker by name): the quote at the size is the proof.
    const goon = cand({ ...nvda.xSol, liquidityUsd: 60_000, quote: quote(0.05, "goonfi-v2", 10_000) });
    const [o] = rankPlacements([goon], ctx({ buyUsd: 5_000 }));
    expect(o?.checks.find((c) => c.code === "liquidity")).toMatchObject({ ok: true });
  });

  it("pools paired with a meme coin don't make the floor: only pools against stablecoins and majors count", () => {
    // NVDAon on BNB: $161k of pools, 98% against a meme coin.
    const memeHeavy = cand({ ...nvda.onBsc, liquidityUsd: 161_000, poolsUsd: 3_200, quote: quote(0.1, "pancake-v3") });
    const [o] = rankPlacements([memeHeavy], ctx({ fundingPct: { bsc: 0 } }));
    expect(o?.checks.find((c) => c.code === "liquidity")).toMatchObject({ ok: false });
  });

  it("a quote below one buy proves nothing about the buy", () => {
    const small = cand({ ...nvda.onEth, quote: quote(0.2, "uniswap-v3", 100) });
    const [o] = rankPlacements([small], ctx({ buyUsd: 500, fundingPct: { ethereum: 0 } }));
    expect(o?.checks.find((c) => c.code === "liquidity")).toMatchObject({ ok: null, text: "Quoted only up to $100.00, below one buy" });
  });

  it("takes the larger of half the round trip and the buy's own impact", () => {
    const size = (roundTripCostPct: number | null, priceImpactBps: number | null) => ({
      roundTripCostPct,
      buy: priceImpactBps === null ? null : { source: "x", router: null, executable: true, amountOut: "1", priceImpactBps, error: null },
    });
    expect(buyCostPct(size(61.6, 5_690))).toBe(56.9); // Wormhole UNI on Solana at $10k
    expect(buyCostPct(size(0.4, 5))).toBe(0.2);
    expect(buyCostPct(size(null, null))).toBeNull();
  });

  it("Tether's gold on other chains is its bridged copy; Paxos issues its own on Solana", () => {
    expect(commodityToken("bsc", "0x21CAEF8A43163EEA865BAEE23B9C2E327696A3BF")).toMatchObject({ symbol: "XAUt0", issuer: "tether", native: false });
    expect(commodityToken("solana", "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW")).toMatchObject({ symbol: "PAXG", native: true });
    // Solana mints are case-sensitive.
    expect(commodityToken("solana", "5ggraemv8zxf2pr5hy72qs5x1bnq6uk2rbtpoqj3wsww")).toBeNull();
  });
});
