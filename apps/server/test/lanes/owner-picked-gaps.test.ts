import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BasketAlternatives, type ChainKey, type Placement, type StockProvider, TokenQuery, type Tradability } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

// ADR 0027, the ways around it an independent review found ("the engine never chooses this issuer"). Harness as in test/lanes/owner-picked-issuer.test.ts: bsc stands in for Solana.
let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "review-backpack-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,bsc", DIVERSIFY_AUTH: "none" }));
  Object.assign(app.chains.get("bsc"), { estimateSwapFee: async () => 1n, estimateApprovalFee: async () => 0n });
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async () => 0.01);
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
const CHAIN: ChainKey = "bsc";
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
function measured(address: string, costPct: number, liquidityUsd = 5_000_000) {
  app.store.setTokenMarket(CHAIN, address, { priceUsd: 1, liquidityUsd, poolsUsd: liquidityUsd, updatedAt: new Date().toISOString() } as never);
  const venue = { source: "uniswap-v3", router: null, executable: true, amountOut: "1000", priceImpactBps: costPct * 100, error: null };
  const size = {
    usd: 10,
    amountIn: "1",
    status: "TRADABLE",
    reason: null,
    buy: venue,
    sell: venue,
    alternatives: [],
    roundTripCostPct: 2 * costPct,
    referenceDeviationPct: null,
  };
  app.store.setKv(`tradability:${CHAIN}:${address}`, {
    ...{ chain: CHAIN, token: address, symbol: null, quoteAsset: "0x", checkedAt: new Date().toISOString(), maxTradableUsd: 10, status: "TRADABLE" },
    sizes: [size],
  } as Tradability);
}
function stock(address: string, symbol: string, provider: StockProvider, ticker: string, costPct: number, liquidityUsd?: number) {
  app.store.upsertTokenSeed({ chain: CHAIN, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: provider, verified: true, tags: [] });
  app.store.setTokenStock(CHAIN, address, { provider, ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null });
  measured(address, costPct, liquidityUsd);
}
const placement = async (body: object) =>
  (await server.inject({ method: "POST", url: "/api/assets/placement", payload: { buyUsd: 5, ...body } })).json() as Placement;

describe("B1: a Backpack token CoinGecko ranks, before (or without) the stock sync taking it", () => {
  // What runRanksSync leaves (catalog.ts:619-620: addMissingRanked + setTokenRanks, no look at the id): SPCX was 802nd on 2026-12-25.
  // It stays so until a stock sync accepts the mint: a day for a newcomer, for ever when CoinGecko's list / the chain can't be read or
  // the mint is refused (providers/backpack.ts:39-47).
  const SPCX = addr(9);
  beforeEach(() => {
    app.store.upsertTokenSeed({
      chain: CHAIN,
      address: SPCX,
      symbol: "SPCX",
      name: "SpaceX",
      decimals: 6,
      logoUrl: null,
      source: "onchain",
      verified: false,
      tags: [],
    });
    app.store.setTokenRanks([{ chain: CHAIN, address: SPCX, rank: 802, coingeckoId: "spacex-backpack-securities" }]);
    measured(SPCX, 0.2);
  });

  it("is not in the trusted universe", () => {
    const trusted = app.store.queryTokens(TokenQuery.parse({ chain: CHAIN, trusted: true })).items.map((t) => t.symbol);
    expect(trusted).not.toContain("SPCX");
  });

  it("gets its CoinGecko id from the rank sync and no rank, tag or verification: no reader finds a coin", () => {
    expect(app.store.getToken(CHAIN, SPCX)).toMatchObject({ rank: null, coingeckoId: "spacex-backpack-securities", verified: false, tags: [] });
    expect(app.store.queryTokens(TokenQuery.parse({ chain: CHAIN, q: "SPCX" })).items).toEqual([]);
  });

  it("a row an older version ranked is outside the trusted universe at once, and unranked by the next rank sync", () => {
    const db = (app.store as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): unknown } } }).db;
    db.prepare("UPDATE tokens SET mcap_rank = 802, verified = 1 WHERE chain = ? AND address = ?").run(CHAIN, SPCX);
    expect(app.store.getToken(CHAIN, SPCX)?.rank).toBe(802);
    expect(app.store.queryTokens(TokenQuery.parse({ chain: CHAIN, trusted: true })).items.map((t) => t.symbol)).not.toContain("SPCX");
    app.store.setTokenRanks([{ chain: CHAIN, address: SPCX, rank: 802, coingeckoId: "spacex-backpack-securities" }]);
    expect(app.store.getToken(CHAIN, SPCX)?.rank).toBeNull();
  });

  it("is never the engine's recommendation", async () => {
    const placed = await placement({ chain: CHAIN, token: SPCX });
    const mine = placed.options.find((o) => o.address === SPCX)!;
    expect({ recommended: mine.recommended, ownerPicked: mine.ownerPicked ?? false }).toEqual({ recommended: false, ownerPicked: true });
  });
});

describe("B3: the fallbacks the server suggests to an agent (GET /api/baskets/:id/alternatives, shown by MCP analyze_basket)", () => {
  it("do not put Backpack's token first, or at all (the panel's own list, lib/stocks.ts fallbackOptions, leaves it out)", async () => {
    stock(addr(1), "MUx", "xstocks", "MU", 0.3, 1_000_000);
    stock(addr(3), "MUon", "ondo", "MU", 0.4, 500_000);
    stock(addr(2), "MU", "backpack", "MU", 0.05, 9_000_000);
    const basket = (
      await server.inject({ method: "POST", url: "/api/baskets", payload: { name: "Chips", chain: CHAIN, items: [{ token: addr(1), weightBps: 10_000 }] } })
    ).json() as { id: string };
    const alt = (await server.inject({ method: "GET", url: `/api/baskets/${basket.id}/alternatives` })).json() as BasketAlternatives;
    expect(alt.items[0]!.suggestions.map((s) => s.provider)).toEqual(["ondo"]);
  });
});
