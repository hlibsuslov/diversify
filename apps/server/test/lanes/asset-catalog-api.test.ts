import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssetCatalog, type ChainKey, FUNDS_AS_OF, type Placement, type StockInfo, type Tradability } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { AssetCatalogPages } from "../../src/engine/asset-catalog.ts";

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-catalog-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,bsc,ethereum", DIVERSIFY_AUTH: "none" }));
  for (const chain of ["bsc", "ethereum"] as const)
    Object.assign(app.chains.get(chain), { estimateSwapFee: async () => 1n, estimateApprovalFee: async () => 0n });
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (chain) => (chain === "bsc" ? 0.01 : 0.5));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const XAUM = "0x23ae4fd8e7844cdbc97775496ebd0e8248656028";
function seed(chain: ChainKey, address: string, symbol: string, ticker?: string, stock: Partial<StockInfo> = {}) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (ticker)
    app.store.setTokenStock(chain, address, {
      ...{ provider: "ondo", ticker, isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null },
      ...stock,
    });
  app.store.setTokenMarket(chain, address, { priceUsd: 1, liquidityUsd: 5_000_000, poolsUsd: 5_000_000, updatedAt: new Date().toISOString() } as never);
}
/** Measured at $10: fills at this cost one way, %, or doesn't answer for the token. */
function measure(chain: ChainKey, token: string, costPct: number, status = "TRADABLE") {
  const venue = { source: "uniswap-v3", router: null, executable: true, amountOut: "1000", priceImpactBps: costPct * 100, error: null };
  const size = { usd: 10, amountIn: "1", status, reason: null, buy: venue, sell: venue, alternatives: [] };
  app.store.setKv(`tradability:${chain}:${token}`, {
    ...{ chain, token, symbol: null, quoteAsset: "0x", checkedAt: new Date().toISOString(), maxTradableUsd: 10, status },
    sizes: [{ ...size, roundTripCostPct: 2 * costPct, referenceDeviationPct: null }],
  } as Tradability);
}
async function catalog(query: string, status = 200): Promise<AssetCatalog> {
  const res = await server.inject({ method: "GET", url: `/api/assets/catalog?${query}` });
  expect(res.statusCode).toBe(status);
  return status === 200 ? AssetCatalog.parse(res.json()) : res.json();
}

describe("GET /api/assets/catalog", () => {
  it("gives each asset the option a placement of the same buy chooses, with its cost and unit", async () => {
    seed("bsc", addr(1), "SPYon", "SPY");
    seed("bsc", addr(2), "SPYx", "SPY", { provider: "xstocks" });
    seed("ethereum", addr(3), "SPYon", "SPY");
    measure("bsc", addr(1), 0.6);
    measure("bsc", addr(2), 0.2);
    measure("ethereum", addr(3), 0.1);
    const page = await catalog("kind=etf&theme=broad&buyUsd=5");
    expect(page).toMatchObject({ kind: "etf", theme: "broad", buyUsd: 5, total: 1, themes: [{ theme: "broad", count: 1 }], fundsAsOf: FUNDS_AS_OF });
    // Ethereum is dearer by its network fee: $0.50 of a $5 buy.
    expect(page.rows[0]).toMatchObject({
      id: "etf:SPY",
      underlying: "sp500",
      options: 3,
      why: null,
      unit: { of: "share", perToken: 1 },
      best: { symbol: "SPYx", chain: "bsc", state: "best", costPct: 0.4, costUsd: 0.02 },
    });
    const { open } = page.rows[0]!;
    const res = await server.inject({ method: "POST", url: "/api/assets/placement", payload: { ...open, buyUsd: 5 } });
    const chosen = (res.json() as Placement).options[0]!;
    expect([chosen.address, chosen.costPct.total]).toEqual([addr(2), 0.4]);
  });

  it("metals: an issuer's tokens in ounces, then funds; what is not measured says so", async () => {
    seed("bsc", XAUM, "XAUm");
    seed("bsc", addr(4), "SLVon", "SLV");
    seed("bsc", addr(5), "XAUm");
    const page = await catalog("kind=commodity");
    expect(page.rows.map((r) => [r.id, r.why?.code, r.best])).toEqual([
      ["commodity:gold:matrixdock", "not_measured", null],
      ["commodity:silver:SLV", "not_measured", null],
    ]);
    expect(page.rows[0]).toMatchObject({ options: 1, unit: { of: "troy_ounce", perToken: 1 }, candidate: { address: XAUM, costUsd: null } });
    expect((await catalog("kind=commodity&theme=silver")).rows.map((r) => r.ticker)).toEqual(["SLV"]);
  });

  it("looking through pages asks for no measurement, and no row waits for one", async () => {
    for (let i = 0; i < 60; i++) {
      seed("bsc", addr(100 + i), `T${i}on`, `T${i}`);
      seed("ethereum", addr(300 + i), `T${i}on`, `T${i}`);
    }
    for (const offset of [0, 20, 40, 0]) {
      const page = await catalog(`kind=stock&limit=20&offset=${offset}`);
      expect([page.rows.length, page.total]).toEqual([20, 60]);
      expect(page.rows.filter((r) => r.queued || r.wait !== null)).toEqual([]);
    }
    expect(app.liquidity.pending()).toBe(0);
  });

  it("a row says that its token waits in the queue when somebody else asked for it, and nothing of the queue's room", async () => {
    for (let i = 0; i < 12; i++) seed("bsc", addr(100 + i), `T${i}on`, `T${i}`);
    app.liquidity.enqueueLook(Array.from({ length: 10 }, (_, i) => ({ chain: "bsc" as const, address: addr(100 + i) })));
    const page = await catalog("kind=stock&limit=20");
    expect(page.rows.filter((r) => r.queued)).toHaveLength(10);
    expect(page.rows.filter((r) => !r.queued).map((r) => r.wait)).toEqual([null, null]);
  });

  it("a foreign or halted share says why, is last, and is never measured", async () => {
    seed("bsc", addr(1), "AI.FRx", "AI.FR", { provider: "xstocks", underlyingIsin: "FR0000120073", listing: { country: "FR", mic: "XPAR" } });
    seed("bsc", addr(2), "TSLAon", "TSLA", { halted: true });
    seed("bsc", addr(3), "AIPon", "AIP");
    const page = await catalog("kind=stock");
    expect(page.rows[0]).toMatchObject({ ticker: "AIP", options: 1 });
    expect(
      page.rows
        .slice(1)
        .map((r) => r.why?.code)
        .sort(),
    ).toEqual(["foreign_listing", "halted"]);
    expect(app.liquidity.pending()).toBe(0);
  });

  it("the same page asked again soon is not ranked again; another buy size, or half a minute later, is", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    seed("bsc", addr(1), "NVDAon", "NVDA");
    const read = vi.spyOn(app.store, "getKv");
    const ranked = async (query: string) => {
      read.mockClear();
      await catalog(query);
      return read.mock.calls.some(([key]) => key === `tradability:bsc:${addr(1)}`);
    };
    expect([await ranked("kind=stock"), await ranked("kind=stock"), await ranked("kind=stock&buyUsd=50")]).toEqual([true, false, true]);
    vi.setSystemTime(Date.now() + 31_000);
    expect(await ranked("kind=stock")).toBe(true);
    vi.useRealTimers();
  });

  it("a page leaves the event loop free between its rows", async () => {
    for (let i = 0; i < 20; i++) seed("bsc", addr(100 + i), `T${i}on`, `T${i}`);
    let turns = 0;
    const { store, chains, prices } = app;
    const page = new AssetCatalogPages({ store, chains, prices, funds: app.catalog.funds }).page({ kind: "stock", buyUsd: 10, offset: 0, limit: 20 });
    let done = false;
    void page.then(() => (done = true));
    while (!done) {
      await new Promise((r) => setImmediate(r));
      turns++;
    }
    expect(turns).toBeGreaterThanOrEqual(20);
  });

  it("refuses a query it can't answer", async () => {
    await catalog("kind=bond", 400);
    await catalog("kind=etf&limit=500", 400);
    await catalog("theme=gold", 400);
  });
});
