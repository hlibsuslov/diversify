import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AssetCatalog,
  type Basket,
  type BasketAlternatives,
  type ChainKey,
  DEFAULT_PLACEMENT_RULES,
  OWNER_PICKED_STOCK_PROVIDERS,
  type Placement,
  type PlacementCandidate,
  placementReason,
  rankPlacements,
  type StockProvider,
  type Tradability,
  TRUSTED_STOCK_PROVIDERS,
  type CrossChainPreview,
} from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

/**
 * ADR 0027: an issuer the owner picks by name (Backpack Securities) is compared like any other and never the engine's choice, and a
 * new issuer changes no basket.
 */

const NOW = "2026-12-25T09:00:00.000Z";
const cand = (symbol: string, issuer: string, costPct: number | null, over: Partial<PlacementCandidate> = {}): PlacementCandidate => ({
  chain: "solana",
  address: symbol,
  symbol,
  issuer,
  kind: "stock",
  verified: true,
  native: true,
  halted: false,
  chainEnabled: true,
  liquidityUsd: 2_000_000,
  quote: costPct === null ? null : { sizeUsd: 100, status: "TRADABLE", oneWayCostPct: costPct, venue: "jupiter-metis", checkedAt: NOW },
  ...over,
});
const ctx = { buyUsd: 50, maxFeePct: 2, now: NOW, rules: DEFAULT_PLACEMENT_RULES, networkFeeUsd: { solana: 0.001 }, fundingPct: { solana: 0 } };

describe("rankPlacements with an issuer the owner picks", () => {
  it("Backpack is such an issuer, and no trusted one is", () => {
    expect(OWNER_PICKED_STOCK_PROVIDERS).toEqual(["backpack"]);
    expect(TRUSTED_STOCK_PROVIDERS.filter((p) => OWNER_PICKED_STOCK_PROVIDERS.includes(p))).toEqual([]);
  });

  it("the cheapest option is not recommended when it is one: the cheapest the engine may choose is", () => {
    // MU on 2026-12-24: Backpack's token was the cheaper buy.
    const options = rankPlacements([cand("MU", "backpack", 0.05, { ownerPicked: true }), cand("MUx", "xstocks", 0.3), cand("MUon", "ondo", 0.4)], ctx);
    expect(options.map((o) => [o.symbol, o.eligible, o.recommended, o.ownerPicked ?? false])).toEqual([
      ["MUx", true, true, false],
      ["MUon", true, false, false],
      ["MU", true, false, true],
    ]);
    expect(placementReason(options)).toMatch(/^MUx \(xstocks\) on solana/);
  });

  it("alone it passes every rule and still nothing is recommended, and the reason says whose decision it is", () => {
    const options = rankPlacements([cand("DKNG", "backpack", 0.2, { ownerPicked: true })], ctx);
    expect(options).toMatchObject([{ symbol: "DKNG", eligible: true, recommended: false, ownerPicked: true }]);
    expect(placementReason(options)).toMatch(/Only DKNG \(backpack\) passes every rule.*the owner's decision/);
    // While another option is still to be measured, that comes first.
    const waiting = rankPlacements([cand("DKNG", "backpack", 0.2, { ownerPicked: true }), cand("DKNGx", "xstocks", null)], ctx);
    expect(waiting.some((o) => o.recommended)).toBe(false);
    expect(placementReason(waiting)).toMatch(/assess the options marked unknown/);
  });

  it("without the mark nothing changes: the cheapest passing option wins as before", () => {
    const options = rankPlacements([cand("MUB", "bstocks", 0.05), cand("MUx", "xstocks", 0.3)], ctx);
    expect(options.map((o) => [o.symbol, o.recommended])).toEqual([
      ["MUB", true],
      ["MUx", false],
    ]);
    expect(options.every((o) => !("ownerPicked" in o))).toBe(true);
  });
});

describe("on a server", () => {
  let dir: string;
  let app: App;
  let server: FastifyInstance;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-owner-picked-"));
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

  // The rule is the issuer's, whatever the chain: a chain this server can run without a network stands in for Solana here.
  const CHAIN: ChainKey = "bsc";
  const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const [MUX, MU, MUON, DKNG] = [addr(1), addr(2), addr(3), addr(4)];
  function seed(address: string, symbol: string, provider: StockProvider, ticker: string, costPct: number) {
    app.store.upsertTokenSeed({ chain: CHAIN, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: provider, verified: true, tags: [] });
    app.store.setTokenStock(CHAIN, address, { provider, ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null });
    app.store.setTokenMarket(CHAIN, address, { priceUsd: 1, liquidityUsd: 5_000_000, poolsUsd: 5_000_000, updatedAt: new Date().toISOString() } as never);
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
  const placement = async (body: object) =>
    (await server.inject({ method: "POST", url: "/api/assets/placement", payload: { buyUsd: 5, ...body } })).json() as Placement;

  it("a placement and the catalog page choose the trusted issuer's token though Backpack's is cheaper", async () => {
    seed(MUX, "MUx", "xstocks", "MU", 0.3);
    seed(MU, "MU", "backpack", "MU", 0.05);
    const placed = await placement({ query: "MU", kind: "stock" });
    expect(placed.options.map((o) => [o.symbol, o.state, o.recommended, o.ownerPicked ?? false])).toEqual([
      ["MUx", "best", true, false],
      ["MU", "fine", false, true],
    ]);
    expect(placed.options[1]!.costPct.total).toBeLessThan(placed.options[0]!.costPct.total!);
    // Asked by the Backpack token itself, the answer is the same: looking at it is not choosing it.
    expect((await placement({ chain: CHAIN, token: MU })).options.find((o) => o.recommended)?.symbol).toBe("MUx");
    const page = (await server.inject({ method: "GET", url: "/api/assets/catalog?kind=stock&buyUsd=5" })).json() as AssetCatalog;
    expect(page.rows.find((r) => r.ticker === "MU")?.best).toMatchObject({ symbol: "MUx", state: "best" });
  });

  it("the preview of a share compares the issuers the engine may choose; Backpack's token only when it is named itself", async () => {
    seed(MUX, "MUx", "xstocks", "MU", 0.3);
    seed(MU, "MU", "backpack", "MU", 0.05);
    seed(DKNG, "DKNG", "backpack", "DKNG", 0.2);
    const preview = async (target: object) =>
      await server.inject({ method: "POST", url: "/api/crosschain/preview", payload: { sourceChain: CHAIN, amountUsd: 5, target } });
    const providers = (res: Awaited<ReturnType<typeof preview>>) => (res.json() as CrossChainPreview).target.representations.map((r) => r.provider);
    expect(providers(await preview({ underlying: "MU" }))).toEqual(["xstocks"]);
    // Asked by the trusted token, the cheaper Backpack one is no "other issuer" to switch to.
    expect(providers(await preview({ chain: CHAIN, token: MUX }))).toEqual(["xstocks"]);
    expect(providers(await preview({ chain: CHAIN, token: MU })).sort()).toEqual(["backpack", "xstocks"]);
    const only = await preview({ underlying: "DKNG" });
    expect(only.statusCode).toBe(404);
    expect(only.json()).toMatchObject({ message: expect.stringMatching(/an issuer the engine never chooses/) });
  });

  it("a share only Backpack has is listed and measured, and recommended to nobody", async () => {
    seed(DKNG, "DKNG", "backpack", "DKNG", 0.2);
    const placed = await placement({ query: "DKNG", kind: "stock" });
    expect(placed.options).toMatchObject([{ symbol: "DKNG", state: "fine", eligible: true, recommended: false, ownerPicked: true }]);
    expect(placed.reason).toMatch(/the engine never chooses that issuer/);
    const page = (await server.inject({ method: "GET", url: "/api/assets/catalog?kind=stock&buyUsd=5" })).json() as AssetCatalog;
    expect(page.rows.find((r) => r.ticker === "DKNG")?.best).toBeNull();
  });

  it("a basket keeps its token and its fallbacks when the new issuer appears; the new token is only offered, with what is not known about it", async () => {
    seed(MUX, "MUx", "xstocks", "MU", 0.3);
    seed(MUON, "MUon", "ondo", "MU", 0.4);
    const saved = (
      await server.inject({
        method: "POST",
        url: "/api/baskets",
        payload: { name: "Chips", chain: CHAIN, items: [{ token: MUX, weightBps: 10_000, alternatives: [MUON] }] },
      })
    ).json() as Basket;
    const read = async () => ((await server.inject({ method: "GET", url: "/api/baskets" })).json() as Basket[]).find((b) => b.id === saved.id)!;
    const before = await read();
    expect(before.items).toMatchObject([{ token: MUX, alternatives: [MUON] }]);

    seed(MU, "MU", "backpack", "MU", 0.05);
    expect(await read()).toEqual(before);
    const offered = (await server.inject({ method: "GET", url: `/api/baskets/${saved.id}/alternatives` })).json() as BasketAlternatives;
    expect(offered.items[0]).toMatchObject({ token: MUX, listed: [MUON] });
    expect(offered.items[0]!.suggestions).toMatchObject([
      { token: MU, provider: "backpack", note: expect.stringMatching(/not a trusted issuer.*freeze, pause, move or burn/) },
    ]);
  });
});
