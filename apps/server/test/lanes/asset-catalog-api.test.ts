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

  it("finds by ticker first, then by name, alias or the words of another language, in one kind or in all", async () => {
    seed("bsc", addr(1), "GOOGLon", "GOOGL");
    seed("bsc", addr(2), "GSon", "GS");
    seed("bsc", addr(3), "SLVon", "SLV");
    seed("bsc", addr(4), "TQQQon", "TQQQ");
    seed("bsc", XAUM, "XAUm");
    const found = async (query: string) => (await catalog(query)).rows.map((r) => r.ticker);
    expect(await found("q=gs")).toEqual(["GS"]);
    expect(await found("q=google")).toEqual(["GOOGL"]);
    expect(await found("q=silver")).toEqual(["SLV"]);
    expect(await found("q=%D0%B7%D0%BE%D0%BB%D0%BE%D1%82%D0%BE&underlyings=gold")).toEqual(["XAUm"]);
    expect(await found("kind=stock&q=silver")).toEqual([]);
    // Every kind: a metal's fund once, a leveraged fund only when asked for by name.
    expect((await found("")).sort()).toEqual(["GOOGL", "GS", "SLV", "XAUm"]);
    expect(await found("q=tqqq")).toEqual(["TQQQ"]);
    // A pasted address is the token itself.
    expect(await found(`q=${addr(2).toUpperCase().replace("0X", "0x")}`)).toEqual(["GS"]);
    expect(await catalog("q=gs")).toMatchObject({ kind: null, themes: [], total: 1 });
  });

  it("keeps to networks and issuers: each asset's best is then the best of them, and the choices stay those of the whole list", async () => {
    seed("bsc", addr(1), "SPYon", "SPY");
    seed("bsc", addr(2), "SPYx", "SPY", { provider: "xstocks" });
    seed("ethereum", addr(3), "SPYx", "SPY", { provider: "xstocks" });
    seed("bsc", addr(4), "TLTon", "TLT");
    measure("bsc", addr(1), 0.6);
    measure("bsc", addr(2), 0.2);
    const whole = await catalog("kind=etf");
    expect(whole.rows.find((r) => r.ticker === "SPY")).toMatchObject({ options: 3, best: { issuer: "xstocks" } });
    expect(whole.chains).toEqual([
      { chain: "bsc", count: 2 },
      { chain: "ethereum", count: 1 },
    ]);
    const ondo = await catalog("kind=etf&issuers=ondo&chains=bsc,solana");
    expect(ondo.rows.find((r) => r.ticker === "SPY")).toMatchObject({ options: 1, best: { chain: "bsc", issuer: "ondo" } });
    expect([ondo.total, ondo.issuers]).toEqual([2, whole.issuers]);
    expect((await catalog("kind=etf&chains=ethereum")).rows).toMatchObject([{ ticker: "SPY", options: 1, candidate: { chain: "ethereum" } }]);
  });

  it("sorts and cuts by cost over the whole list, not the page; an unknown cost is last and within no limit", async () => {
    for (let i = 1; i <= 6; i++) seed("bsc", addr(i), `T${i}on`, `T${i}`);
    for (const [i, cost] of [0.5, 0.2, 0.9, 0.1, 0.3].entries()) measure("bsc", addr(i + 1), cost);
    const tickers = async (query: string) => (await catalog(`kind=stock&${query}`)).rows.map((r) => r.ticker);
    expect(await tickers("sort=cost&limit=2")).toEqual(["T4", "T2"]);
    expect(await tickers("sort=cost&limit=2&offset=2")).toEqual(["T5", "T1"]);
    expect(await tickers("sort=cost&desc=true")).toEqual(["T3", "T1", "T5", "T2", "T4", "T6"]);
    expect(await tickers("sort=name&desc=1&limit=2")).toEqual(["T6", "T5"]);
    expect(await catalog("kind=stock&buyable=true&limit=2")).toMatchObject({ total: 5 });
    const costs = (await catalog("kind=stock&sort=cost")).rows.map((r) => r.candidate?.costPct ?? null);
    expect((await catalog(`kind=stock&maxCostPct=${costs[2]}`)).total).toBe(3);
    // Reading the whole list asks for no measurement either.
    expect(app.liquidity.pending()).toBe(0);
  });

  it("ranks an asset once for one buy: every order, filter and search about costs shares it, asked for at once too", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    for (let i = 1; i <= 4; i++) {
      seed("bsc", addr(i), `T${i}on`, `T${i}`);
      measure("bsc", addr(i), i / 10);
    }
    const read = vi.spyOn(app.store, "getKv");
    const ranked = async (...queries: string[]) => {
      read.mockClear();
      await Promise.all(queries.map((q) => catalog(`kind=stock&${q}`)));
      return read.mock.calls.filter(([key]) => key.startsWith("tradability:bsc:")).length;
    };
    const once = await ranked("limit=1");
    expect(await ranked("sort=cost&limit=1", "sort=cost&desc=1&limit=1", "buyable=1&limit=1", "maxCostPct=1&limit=1", "q=t2&sort=cost")).toBe(3 * once);
    // Half a minute later only what is shown is ranked again; the order may be two minutes old.
    vi.setSystemTime(Date.now() + 31_000);
    expect(await ranked("sort=cost&limit=1")).toBe(once);
    vi.setSystemTime(Date.now() + 121_000);
    expect(await ranked("sort=cost&limit=1")).toBe(4 * once);
    vi.useRealTimers();
  });

  it("a row shown is at most half a minute old, however old the order it stands in", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    seed("bsc", addr(1), "NVDAon", "NVDA");
    measure("bsc", addr(1), 0.1);
    expect((await catalog("kind=stock&sort=cost")).rows[0]?.best).not.toBeNull();
    seed("bsc", addr(1), "NVDAon", "NVDA", { halted: true });
    vi.setSystemTime(Date.now() + 31_000);
    expect((await catalog("kind=stock&sort=cost")).rows[0]).toMatchObject({ best: null, why: { code: "halted" } });
    vi.useRealTimers();
  });

  it("reads the queue of measurements once for a page, not for every token on it", async () => {
    for (let i = 0; i < 20; i++) seed("bsc", addr(100 + i), `T${i}on`, `T${i}`);
    const alone = [vi.spyOn(app.liquidity, "position"), vi.spyOn(app.liquidity, "waitOf")];
    const glance = vi.spyOn(app.liquidity, "glance");
    const prepare = vi.spyOn(app.store.db, "prepare");
    await catalog("kind=stock&limit=20");
    expect(glance).toHaveBeenCalledTimes(1);
    expect(alone[0]).toHaveBeenCalledTimes(20);
    expect(prepare.mock.calls.filter(([sql]) => sql.includes("liquidity_due WHERE cooldown_until"))).toHaveLength(1);
  });

  it("a theme without a kind finds what is listed under two", async () => {
    seed("bsc", addr(3), "SLVon", "SLV");
    const inKind = (await catalog("kind=etf&theme=commodities")).total;
    expect((await catalog("theme=commodities")).total).toBe(inKind);
    expect(inKind).toBeGreaterThan(0);
  });

  it("refuses a query it can't answer", async () => {
    await catalog("kind=bond", 400);
    await catalog("kind=etf&limit=500", 400);
    await catalog("chains=moon", 400);
    await catalog("sort=mood", 400);
  });
});
