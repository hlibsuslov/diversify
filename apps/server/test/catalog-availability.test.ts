import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type TokenPage as TokenPageSchema,
  tradabilitySummary,
  type AssetRepresentationGroup,
  type StockProvider,
  type Strategy,
  type Tradability,
  type TradabilityStatus,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { configFingerprint } from "../src/engine/replan.ts";

/**
 * The catalog's availability filters and what its rows and comparisons say about the last tradability assessment of each token.
 * A token nobody assessed is "not_checked": it matches no availability filter and no number about it is made up.
 */

type TokenPage = z.infer<typeof TokenPageSchema>;

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-catalog-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

function seed(n: number, symbol: string, over: { chain?: "ethereum" | "bsc"; provider?: StockProvider; ticker?: string; name?: string } = {}): string {
  const chain = over.chain ?? "ethereum";
  const address = addr(n);
  app.store.upsertTokenSeed({ chain, address, symbol, name: over.name ?? symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (over.provider) {
    app.store.setTokenStock(chain, address, {
      provider: over.provider,
      ticker: over.ticker ?? "NVDA",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: null,
      referenceAt: null,
    });
  }
  return address;
}

type Size = Tradability["sizes"][number];
const venue = { source: "uniswap-v3", router: null, executable: true, amountOut: "1", priceImpactBps: 5, error: null };
/** One quoted size: a buy and a way out when the status works, nothing otherwise (as the assessment records them). */
function size(usd: number, status: TradabilityStatus, over: Partial<Size> = {}): Size {
  const works = status === "TRADABLE" || status === "TRADABLE_WITH_LIMITS";
  return {
    usd,
    amountIn: String(usd * 1e6),
    status,
    reason: null,
    paths: [],
    buy: works ? venue : null,
    sell: works ? venue : null,
    alternatives: [],
    roundTripCostPct: null,
    referenceDeviationPct: null,
    ...over,
  };
}
function assess(address: string, sizes: Size[], chain: "ethereum" | "bsc" = "ethereum", checkedAt = "2026-12-14T10:00:00.000Z"): void {
  const working = sizes.filter((s) => s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS");
  const result: Tradability = {
    chain,
    token: address,
    symbol: null,
    quoteAsset: USDT,
    checkedAt,
    sizes,
    maxTradableUsd: working.length ? Math.max(...working.map((s) => s.usd)) : null,
    status: sizes[0]!.status,
  };
  app.store.setKv(`tradability:${chain}:${address}`, result);
}

/** Nine tokens, eight of them assessed in a different way each. */
function catalog() {
  const t = {
    nvdaX: seed(1, "NVDAx", { provider: "xstocks", name: "NVIDIA xStock" }),
    nvdaOndo: seed(2, "NVDAon", { provider: "ondo", name: "NVIDIA (Ondo Tokenized)" }),
    nvdaB: seed(3, "NVDAB", { provider: "bstocks", chain: "bsc", name: "NVIDIA bStock" }),
    tslaX: seed(4, "TSLAx", { provider: "xstocks", ticker: "TSLA", name: "Tesla xStock" }),
    aaplX: seed(5, "AAPLx", { provider: "xstocks", ticker: "AAPL", name: "Apple xStock" }),
    msftX: seed(6, "MSFTx", { provider: "xstocks", ticker: "MSFT", name: "Microsoft xStock" }),
    amznX: seed(7, "AMZNx", { provider: "xstocks", ticker: "AMZN", name: "Amazon xStock" }),
    coinX: seed(8, "COINx", { provider: "xstocks", ticker: "COIN", name: "Coinbase xStock" }),
    weth: seed(9, "WETH9"),
  };
  assess(t.nvdaX, [size(1, "TRADABLE"), size(10, "TRADABLE"), size(100, "TRADABLE")]);
  // $1 is too small to route; from $10 on it works: "available from $10".
  assess(t.nvdaOndo, [size(1, "INSUFFICIENT_LIQUIDITY", { buy: venue }), size(10, "TRADABLE_WITH_LIMITS"), size(100, "TRADABLE_WITH_LIMITS")]);
  assess(t.nvdaB, [size(1, "MARKET_CLOSED"), size(10, "MARKET_CLOSED")], "bsc");
  // Buys but can't be sold back: no size works, and the way out is missing.
  assess(t.tslaX, [size(1, "NO_SELL_ROUTE", { buy: venue }), size(10, "EXCESSIVE_PRICE_IMPACT", { buy: venue })]);
  // No route the engine executes, one the engine only reads.
  assess(t.aaplX, [
    size(1, "NO_BUY_ROUTE", { alternatives: [{ source: "jupiter-order", router: null, executable: false, amountOut: "5", priceImpactBps: 1, error: null }] }),
  ]);
  assess(t.msftX, [size(1, "HALTED")]);
  assess(t.amznX, [size(1, "PROVIDER_UNAVAILABLE")]);
  return t;
}

async function tokens(query: string): Promise<TokenPage> {
  const res = await server.inject({ method: "GET", url: `/api/tokens?${query}&sort=symbol&limit=50` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as TokenPage;
}
const symbols = (p: TokenPage) => p.items.map((t) => t.symbol).sort();

describe("reading the last assessment of a token", () => {
  it("says available now, available from a size, waiting for the market, no liquidity, an alternative route, restricted or no data", () => {
    const t = catalog();
    const status = (address: string, chain: "ethereum" | "bsc" = "ethereum") =>
      tradabilitySummary(app.store.getKv<Tradability>(`tradability:${chain}:${address}`));
    expect(status(t.nvdaX)).toMatchObject({ status: "available_now", fromUsd: 1, maxTradableUsd: 100, canBuy: true, canSell: true });
    expect(status(t.nvdaOndo)).toMatchObject({ status: "available_from", fromUsd: 10, maxTradableUsd: 100, canBuy: true });
    expect(status(t.nvdaB, "bsc")).toMatchObject({ status: "waiting_for_market", fromUsd: null, maxTradableUsd: null, canBuy: false, canSell: false });
    expect(status(t.tslaX)).toMatchObject({ status: "insufficient_liquidity", canBuy: false, canSell: false });
    expect(status(t.aaplX)).toMatchObject({ status: "alternative_route", canBuy: false });
    expect(status(t.msftX)).toMatchObject({ status: "restricted" });
    expect(status(t.amznX)).toMatchObject({ status: "data_unavailable", maxTradableUsd: null });
    expect(tradabilitySummary(null)).toBeNull();
  });
});

describe("GET /api/tokens: availability filters", () => {
  it("filters by issuer", async () => {
    catalog();
    expect(symbols(await tokens("issuer=ondo"))).toEqual(["NVDAon"]);
    expect(symbols(await tokens("issuer=bstocks"))).toEqual(["NVDAB"]);
    expect(symbols(await tokens("issuer=xstocks&chain=ethereum"))).toEqual(["AAPLx", "AMZNx", "COINx", "MSFTx", "NVDAx", "TSLAx"]);
    expect((await server.inject({ method: "GET", url: "/api/tokens?issuer=nobody" })).statusCode).toBe(400);
  });

  it("available to buy and available to sell read the last assessment; a token never assessed matches neither", async () => {
    catalog();
    expect(symbols(await tokens("availableToBuy=true"))).toEqual(["NVDAon", "NVDAx"]);
    expect(symbols(await tokens("availableToSell=true"))).toEqual(["NVDAon", "NVDAx"]);
    expect(symbols(await tokens("availableToBuy=true&issuer=xstocks"))).toEqual(["NVDAx"]);
    expect(symbols(await tokens("availableToBuy=true&assetClass=crypto"))).toEqual([]);
  });

  it("available for my amount needs the amount within the sizes that were checked and work", async () => {
    catalog();
    expect(symbols(await tokens("availableForUsd=50"))).toEqual(["NVDAon", "NVDAx"]);
    expect(symbols(await tokens("availableForUsd=1"))).toEqual(["NVDAx"]); // Ondo's tokens only work from $10
    expect(symbols(await tokens("availableForUsd=100"))).toEqual(["NVDAon", "NVDAx"]);
    expect(symbols(await tokens("availableForUsd=500"))).toEqual([]); // above what was checked: not shown as available
  });

  it("trading status picks each state, and not_checked picks the tokens nobody assessed", async () => {
    catalog();
    expect(symbols(await tokens("tradingStatus=available_now"))).toEqual(["NVDAx"]);
    expect(symbols(await tokens("tradingStatus=available_from"))).toEqual(["NVDAon"]);
    expect(symbols(await tokens("tradingStatus=waiting_for_market"))).toEqual(["NVDAB"]);
    expect(symbols(await tokens("tradingStatus=insufficient_liquidity"))).toEqual(["TSLAx"]);
    expect(symbols(await tokens("tradingStatus=alternative_route"))).toEqual(["AAPLx"]);
    expect(symbols(await tokens("tradingStatus=restricted"))).toEqual(["MSFTx"]);
    expect(symbols(await tokens("tradingStatus=data_unavailable"))).toEqual(["AMZNx"]);
    expect(symbols(await tokens("tradingStatus=not_checked"))).toEqual(["COINx", "WETH9"]);
    // Not checked can't also be available.
    expect(symbols(await tokens("tradingStatus=not_checked&availableToBuy=true"))).toEqual([]);
  });

  it("keeps pagination and the total with the filters", async () => {
    catalog();
    const first = (await (await server.inject({ method: "GET", url: "/api/tokens?availableToBuy=true&sort=symbol&limit=1&offset=0" })).json()) as TokenPage;
    const second = (await (await server.inject({ method: "GET", url: "/api/tokens?availableToBuy=true&sort=symbol&limit=1&offset=1" })).json()) as TokenPage;
    expect([first.total, second.total]).toEqual([2, 2]);
    expect([first.items[0]!.symbol, second.items[0]!.symbol]).toEqual(["NVDAon", "NVDAx"]);
    // The company search and the filters work together: "nvidia" finds NVDA from every issuer, the filter keeps what can be bought.
    expect(symbols(await tokens("q=nvidia&availableToBuy=true&relevance=true"))).toEqual(["NVDAon", "NVDAx"]);
    expect(symbols(await tokens("q=nvidia&relevance=true"))).toEqual(["NVDAB", "NVDAon", "NVDAx"]);
  });

  it("lists what the last assessment says for each token of the page, and leaves a token never assessed out", async () => {
    const t = catalog();
    const page = await tokens("assetClass=stock");
    expect(page.availability).toBeDefined();
    expect(page.availability![`ethereum:${t.nvdaX}`]).toMatchObject({ status: "available_now", maxTradableUsd: 100, checkedAt: "2026-12-14T10:00:00.000Z" });
    expect(page.availability![`ethereum:${t.nvdaOndo}`]).toMatchObject({ status: "available_from", fromUsd: 10 });
    expect(page.availability![`bsc:${t.nvdaB}`]).toMatchObject({ status: "waiting_for_market", maxTradableUsd: null });
    expect(page.availability).not.toHaveProperty(`ethereum:${t.coinX}`);
    expect(Object.keys(page.availability!)).toHaveLength(7);
  });
});

describe("GET /api/assets/representations", () => {
  it("groups a company's tokens by issuer and chain for 'NVIDIA', each with its own last assessment and its company name", async () => {
    const t = catalog();
    const res = await server.inject({ method: "GET", url: "/api/assets/representations?query=NVIDIA" });
    expect(res.statusCode, res.body).toBe(200);
    const groups = res.json() as AssetRepresentationGroup[];
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ underlying: "NVDA", name: "NVIDIA" });
    const by = (symbol: string) => groups[0]!.representations.find((r) => r.symbol === symbol)!;
    expect(groups[0]!.representations.map((r) => `${r.provider}:${r.chain}`).sort()).toEqual(["bstocks:bsc", "ondo:ethereum", "xstocks:ethereum"]);
    expect(by("NVDAx")).toMatchObject({ address: t.nvdaX, tradability: { status: "TRADABLE", tradingStatus: "available_now", maxTradableUsd: 100 } });
    // The raw status is the one at the smallest size ($1 could not be routed); the reading says it works from $10.
    expect(by("NVDAon").tradability).toMatchObject({ status: "INSUFFICIENT_LIQUIDITY", tradingStatus: "available_from", fromUsd: 10 });
    expect(by("NVDAB").tradability).toMatchObject({ tradingStatus: "waiting_for_market", maxTradableUsd: null });
  });

  it("a token never assessed has no assessment at all, not an empty one", async () => {
    seed(1, "NVDAx", { provider: "xstocks", name: "NVIDIA xStock" });
    const groups = (await (await server.inject({ method: "GET", url: "/api/assets/representations?query=nvda" })).json()) as AssetRepresentationGroup[];
    expect(groups[0]!.representations[0]).toMatchObject({ symbol: "NVDAx", tradability: null });
  });

  it("finds a company's tokens by its name even when a token's own name leaves the company out", async () => {
    seed(1, "NVDAx", { provider: "xstocks", name: "xStock NVDA" });
    const groups = (await (await server.inject({ method: "GET", url: "/api/assets/representations?query=nvidia" })).json()) as AssetRepresentationGroup[];
    expect(groups.map((g) => g.underlying)).toEqual(["NVDA"]);
  });
});

describe("the strategy's pricing policy through the API", () => {
  let made = 0;
  async function wallet(): Promise<string> {
    const address = `0x${(++made).toString(16).padStart(40, "1")}`;
    const res = await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "watch", chain: "mock", label: `Watched ${made}`, address } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { id: string }).id;
  }
  async function basket(): Promise<string> {
    const token = MOCK_TOKENS[1]!.address;
    const res = await server.inject({
      method: "POST",
      url: "/api/baskets",
      payload: { name: `B ${made}`, chain: "mock", items: [{ token, weightBps: 10_000 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { id: string }).id;
  }
  const create = async (extra: Record<string, unknown>) => {
    const walletId = await wallet();
    const basketId = await basket();
    return server.inject({
      method: "POST",
      url: "/api/strategies",
      payload: { name: "S", walletId, percentBps: 5000, allocation: { mode: "basket", basketId }, ...extra },
    });
  };
  const put = (id: string, body: unknown) => server.inject({ method: "PUT", url: `/api/strategies/${id}`, payload: body as object });

  it("a new strategy that names no policy buys at once (ANY_TIME_DEX)", async () => {
    const res = await create({});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ pricingPolicy: "ANY_TIME_DEX", stockRules: { tradingHours: "any", maxPremiumPct: 2 } });
  });

  it("a strategy created with only the older stock rules reads back with the policy they stand for", async () => {
    const strict = await create({ stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait" } });
    expect(strict.statusCode, strict.body).toBe(200);
    expect(strict.json()).toMatchObject({ pricingPolicy: "STRICT_MARKET_HOURS", stockRules: { tradingHours: "market_hours" } });
    const anyTime = await create({ stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "last_close" } });
    expect(anyTime.json()).toMatchObject({ pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED", stockRules: { tradingHours: "any", closedMarket: "last_close" } });
  });

  it("a policy given wins over the older rules, which are stored to match", async () => {
    const res = await create({ pricingPolicy: "ADAPTIVE" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ pricingPolicy: "ADAPTIVE", stockRules: { tradingHours: "any", closedMarket: "wait", maxPremiumPct: 2 } });
    const extended = await create({ pricingPolicy: "EXTENDED_HOURS" });
    expect(extended.json()).toMatchObject({ pricingPolicy: "EXTENDED_HOURS", stockRules: { tradingHours: "market_hours" } });
  });

  it("refuses a policy that lets stocks buy outside the regular session without a premium limit, and allows STRICT_MARKET_HOURS without one", async () => {
    for (const pricingPolicy of ["EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"]) {
      const res = await create({ pricingPolicy, stockRules: { tradingHours: "any", maxPremiumPct: null, closedMarket: "wait" } });
      expect(res.statusCode, pricingPolicy).toBe(400);
      expect(res.json()).toMatchObject({ error: "bad_stock_rules" });
    }
    const strict = await create({
      pricingPolicy: "STRICT_MARKET_HOURS",
      stockRules: { tradingHours: "market_hours", maxPremiumPct: null, closedMarket: "wait" },
    });
    expect(strict.statusCode, strict.body).toBe(200);
  });

  it("a client that sends the strategy back with only the older rules changed means those rules", async () => {
    const created = (await create({ pricingPolicy: "ADAPTIVE" })).json() as Strategy;
    const { id, lifecycle: _l, closedAt: _c, chain: _ch, createdAt: _ca, updatedAt: _u, state: _s, ...input } = created;
    // The echo of the policy it was given, and a changed tradingHours: the rules are what the client edited.
    const edited = await put(id, { ...input, stockRules: { ...created.stockRules, tradingHours: "market_hours" } });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ pricingPolicy: "STRICT_MARKET_HOURS", stockRules: { tradingHours: "market_hours" } });
    // A changed policy is the client's choice, whatever the rules next to it say.
    const chosen = await put(id, {
      ...input,
      pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED",
      stockRules: { ...created.stockRules, tradingHours: "market_hours" },
    });
    expect(chosen.json()).toMatchObject({ pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED", stockRules: { tradingHours: "any" } });
    // Nothing about the stock rules edited: the policy stays.
    const kept = await put(id, {
      ...input,
      pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED",
      stockRules: { ...created.stockRules, tradingHours: "any" },
      name: "Renamed",
    });
    expect(kept.json()).toMatchObject({ pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED", name: "Renamed" });
  });

  it("the plan fingerprint follows the policy, and a policy the older rules already say changes nothing", async () => {
    const created = (await create({ stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait" } })).json() as Strategy;
    const row = () => app.store.getStrategy(created.id)!;
    const legacy = configFingerprint(app.store, row());
    // The same policy named outright is the same plan.
    const { id, lifecycle: _l, closedAt: _c, chain: _ch, createdAt: _ca, updatedAt: _u, state: _s, ...input } = created;
    expect((await put(id, { ...input, pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED" })).statusCode).toBe(200);
    expect(configFingerprint(app.store, row())).toBe(legacy);
    // Another policy is another plan, even where the older rules read the same (any time: ADAPTIVE).
    expect((await put(id, { ...input, pricingPolicy: "ADAPTIVE" })).statusCode).toBe(200);
    const adaptive = configFingerprint(app.store, row());
    expect(adaptive).not.toBe(legacy);
    expect((await put(id, { ...input, pricingPolicy: "EXTENDED_HOURS" })).statusCode).toBe(200);
    const extended = configFingerprint(app.store, row());
    expect(new Set([legacy, adaptive, extended]).size).toBe(3);
  });

  it("capabilities say whether a reference source prices extended hours (the issuer API does) and list the policies", async () => {
    const caps = (await (await server.inject({ method: "GET", url: "/api/capabilities" })).json()) as {
      referencePrices: { id: string; extendedHours: boolean }[];
      features: string[];
    };
    expect(caps.referencePrices.length).toBeGreaterThan(0);
    expect(caps.referencePrices.find((p) => p.id === "xstocks")?.extendedHours).toBe(true);
    expect(caps.referencePrices.find((p) => p.id === "pyth")?.extendedHours).toBe(false);
    expect(caps.features.join(" ")).toMatch(/EXTENDED_HOURS/);
    expect(caps.features.join(" ")).toMatch(/ANY_TIME_DEX/);
  });
});
