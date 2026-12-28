import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, strategyFixture, textOf, tool } from "./helpers.ts";

/** Tradability, representations and closing a strategy through MCP. */

const now = "2026-12-14T12:00:00.000Z";
const venue = (over: Record<string, unknown>) => ({
  source: "jupiter-metis",
  router: "FluxBeam",
  executable: true,
  amountOut: "17736",
  priceImpactBps: 7600,
  error: null,
  ...over,
});
const assessment = {
  chain: "solana",
  token: "XshuHQ6o6SVpUNawvnnTMxsZ4tacZsNgVCLorv7TkFq",
  symbol: "ASMLx",
  quoteAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  checkedAt: now,
  sizes: [
    {
      usd: 1,
      amountIn: "1000000",
      status: "EXCESSIVE_PRICE_IMPACT",
      reason: "price impact 76.00% is over 3.00%",
      buy: venue({}),
      sell: venue({ amountOut: "700000", priceImpactBps: 10 }),
      alternatives: [venue({ source: "jupiter-order", router: "okx", executable: false, amountOut: "77647", priceImpactBps: 251 })],
      roundTripCostPct: 30,
      referenceDeviationPct: null,
    },
  ],
  maxTradableUsd: null,
  status: "EXCESSIVE_PRICE_IMPACT",
};
const op = (status: string, result: unknown = null) => ({
  id: "op1",
  kind: "tradability",
  status,
  progress: { done: status === "done" ? 1 : 0, total: 1 },
  result,
  error: null,
  createdAt: now,
  updatedAt: now,
});

describe("tradability tools", () => {
  it("get_tradability answers with each size's status, the round trip and a better quote it can't execute", async () => {
    const { api, calls } = fakeApi({
      "POST /api/tradability": { body: op("running") },
      "GET /api/operations/op1": { body: op("done", [assessment]) },
    });
    const text = textOf(await tool("get_tradability").call({ chain: "solana", tokens: [assessment.token], sizesUsd: [1] }, createToolContext(api)));
    expect(calls[0]).toMatchObject({ method: "POST", body: { chain: "solana", tokens: [assessment.token], sizesUsd: [1] } });
    expect(text).toContain("EXCESSIVE_PRICE_IMPACT");
    expect(text).toContain("round trip costs 30.00%");
    expect(text).toContain("jupiter-order (quotes only, not executable here) offers 77647 base units out");
  });

  it("get_tradability says of a price-only venue that nothing can be bought there, and whether it verified its price", async () => {
    const cow = venue({ source: "cow", router: null, executable: false, amountOut: "80000", priceImpactBps: null, verified: false });
    const size = { ...assessment.sizes[0]!, alternatives: [...assessment.sizes[0]!.alternatives, cow] };
    const { api } = fakeApi({ "POST /api/tradability": { body: op("done", [{ ...assessment, sizes: [size] }]) } });
    const text = textOf(await tool("get_tradability").call({ chain: "solana", tokens: [assessment.token], sizesUsd: [1] }, createToolContext(api)));
    expect(text).toContain("jupiter-order (quotes only, not executable here) offers 77647 base units out");
    expect(text).toContain("cow (a price only, not verified by the venue; nothing can be bought there from here) offers 80000 base units out");
  });

  it("get_operation_status says a running operation is still running, with its progress", async () => {
    const { api } = fakeApi({ "GET /api/operations/op1": { body: op("running") } });
    const text = textOf(await tool("get_operation_status").call({ operationId: "op1" }, createToolContext(api)));
    expect(text).toContain("is running: 0/1 done");
  });

  it("compare_asset_representations says what each token's last check found, by the catalog's labels, with the company name", async () => {
    const checked = {
      status: "TRADABLE_WITH_LIMITS",
      tradingStatus: "available_from",
      fromUsd: 10,
      maxTradableUsd: 100,
      canBuy: true,
      canSell: true,
      checkedAt: now,
    };
    const { api } = fakeApi({
      "GET /api/assets/representations": {
        body: [
          {
            underlying: "NVDA",
            name: "NVIDIA",
            isin: null,
            representations: [
              { chain: "solana", address: "Xsh", symbol: "NVDAx", provider: "xstocks", multiplier: 1, halted: false, liquidityUsd: 900, tradability: checked },
              { chain: "bsc", address: "0xb", symbol: "NVDAB", provider: "bstocks", multiplier: 1, halted: false, liquidityUsd: null, tradability: null },
            ],
          },
        ],
      },
    });
    const text = textOf(await tool("compare_asset_representations").call({ query: "NVIDIA" }, createToolContext(api)));
    expect(text).toContain("«NVDA» («NVIDIA»)");
    expect(text).toContain(`last assessed TRADABLE_WITH_LIMITS (available from a larger size; up to $100.00, from $10.00) at ${now}`);
    expect(text).toMatch(/NVDAB.*liquidity unknown, not assessed yet/);
  });

  it("compare_asset_representations keeps each issuer's token apart", async () => {
    const { api } = fakeApi({
      "GET /api/assets/representations": {
        body: [
          {
            underlying: "ASML",
            isin: "NL0010273215",
            representations: [
              { chain: "solana", address: "Xsh", symbol: "ASMLx", provider: "xstocks", multiplier: 1, halted: false, liquidityUsd: 900, tradability: null },
              { chain: "solana", address: "1eL", symbol: "ASMLon", provider: "ondo", multiplier: 1, halted: false, liquidityUsd: null, tradability: null },
            ],
          },
        ],
      },
    });
    const text = textOf(await tool("compare_asset_representations").call({ query: "ASML" }, createToolContext(api)));
    expect(text).toContain("ISIN");
    expect(text).toMatch(/ASMLx.*by.*xstocks/);
    expect(text).toMatch(/ASMLon.*by.*ondo.*not assessed yet/);
  });
});

describe("closing a strategy", () => {
  it("close_strategy needs the typed confirmation and sends nothing without it", async () => {
    const { api, calls } = fakeApi({});
    const result = await tool("close_strategy").call({ strategyId: "s1", confirm: "yes" }, createToolContext(api));
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("close_strategy releases the pot, or transfers it to the strategy named", async () => {
    const closed = { strategy: strategyFixture({ lifecycle: "archived", closedAt: now }), cancelled: 1, moved: 2, supersededRuns: 0 };
    const { api, calls } = fakeApi({ "POST /api/strategies/s1/close": { body: closed } });
    const text = textOf(await tool("close_strategy").call({ strategyId: "s1", transferToStrategyId: "s2", confirm: "CLOSE STRATEGY" }, createToolContext(api)));
    expect(calls[0]!.body).toEqual({ pot: { action: "transfer", strategyId: "s2" }, confirm: "CLOSE STRATEGY" });
    expect(text).toContain("1 unsigned buy(s) cancelled, 2 pot credit(s) transferred");
    await tool("close_strategy").call({ strategyId: "s1", confirm: "CLOSE STRATEGY" }, createToolContext(api));
    expect(calls[1]!.body).toEqual({ pot: { action: "release" }, confirm: "CLOSE STRATEGY" });
  });
});

describe("the other asset and lifecycle tools", () => {
  it("get_capabilities lists enabled chains with which venues execute, reference sources and issuers", async () => {
    const { api } = fakeApi({
      "GET /api/capabilities": {
        body: {
          chains: [
            {
              chain: "solana",
              enabled: true,
              venues: [
                { id: "jupiter-metis", executable: true, note: "" },
                { id: "jupiter-order", executable: false, note: "" },
              ],
            },
            { chain: "ethereum", enabled: false, venues: [] },
          ],
          referencePrices: [{ id: "pyth", configured: false, note: "" }],
          issuers: [{ provider: "xstocks", chain: "solana", tokens: 1542, withLiquidity: 80 }],
          features: [],
        },
      },
    });
    const text = textOf(await tool("get_capabilities").call({}, createToolContext(api)));
    expect(text).toContain("solana: jupiter-metis, jupiter-order (quotes only)");
    expect(text).not.toContain("ethereum");
    expect(text).toContain("pyth NOT configured");
    expect(text).toContain("xstocks on solana: 1542 (80 with liquidity data)");
  });

  it("analyze_basket starts a basket assessment and reports a failed operation as such", async () => {
    const failed = { ...op("failed"), error: "provider down" };
    const { api, calls } = fakeApi({ "POST /api/baskets/b1/tradability": { body: failed } });
    const text = textOf(await tool("analyze_basket").call({ basketId: "b1", amountUsd: 3.8 }, createToolContext(api)));
    expect(calls[0]).toMatchObject({ body: { amountUsd: 3.8 } });
    expect(text).toContain("failed");
    expect(text).toContain("provider down");
  });

  it("analyze_basket also names the same share from other issuers that an item could take as fallbacks", async () => {
    const alternatives = {
      basketId: "b1",
      items: [
        {
          token: "Vx1",
          symbol: "Vx",
          ticker: "V",
          provider: "xstocks",
          listed: [],
          room: 5,
          suggestions: [{ token: "Von1", symbol: "Von", provider: "ondo", halted: false, liquidityUsd: 50_000, tradability: null, note: "bought with USDC" }],
        },
        { token: "IBMx1", symbol: "IBMx", ticker: "IBM", provider: "xstocks", listed: [], room: 5, suggestions: [] },
      ],
    };
    const { api } = fakeApi({
      "POST /api/baskets/b1/tradability": { body: { ...op("failed"), error: "provider down" } },
      "GET /api/baskets/b1/alternatives": { body: alternatives },
    });
    const text = textOf(await tool("analyze_basket").call({ basketId: "b1", amountUsd: 3.8 }, createToolContext(api)));
    expect(text).toContain("Fallbacks from other issuers");
    expect(text).toContain("«Vx» («xstocks»): «Von» («ondo», Von1, liquidity $50,000.00, not assessed; bought with USDC)");
    expect(text).not.toContain("IBMx");
  });

  it("preview_strategy_close says what closing would cancel and where the pot can go", async () => {
    const preview = {
      strategyId: "s1",
      name: "Tech Future 20",
      lifecycle: "active",
      closable: true,
      blockers: [],
      pot: [{ asset: "USDT", symbol: "USDT", amount: "630202", simulated: false }],
      cancellable: [{ executionId: "e1", asset: "USDT", status: "pending" }],
      unsettled: [],
      transferTargets: [{ strategyId: "s2", name: "Savings" }],
      openRuns: 0,
      note: "Tokens already bought stay in the wallet: closing sells nothing and sends nothing anywhere.",
    };
    const { api } = fakeApi({ "GET /api/strategies/s1/close-preview": { body: preview } });
    const text = textOf(await tool("preview_strategy_close").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("630202 base units of «USDT»");
    expect(text).toContain("Cancelled on close: 1 unsigned buy(s)");
    expect(text).toContain("«Savings» [id s2]");
  });

  it("archive_strategy archives and names it", async () => {
    const { api } = fakeApi({ "POST /api/strategies/s1/archive": { body: strategyFixture({ lifecycle: "archived", closedAt: now }) } });
    expect(textOf(await tool("archive_strategy").call({ strategyId: "s1" }, createToolContext(api)))).toContain("archived");
  });
});
