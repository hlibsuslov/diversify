import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketFigures, type ChainKey, type StockProvider } from "@diversify/shared";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { MARKET_BUDGET, MarketDataService } from "../../src/market/service.ts";
import { lastPriced } from "../../src/market/shares.ts";
import { fetchEdgarTickers, latestShares } from "../../src/tokens/providers/edgar.ts";
import { readXStockPrice } from "../../src/tokens/providers/xstocks.ts";
import { json, mockFetch, requestedUrls } from "../tokens/mockFetch.ts";

const MIN = 60_000;
/** Monday 2026-12-21, 10:00 in New York: the regular session. */
const T0 = Date.parse("2026-12-21T15:00:00Z");
const CONTACT = "Example Ltd ops@example.com";
const evm = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

let dir: string;
let app: App;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-shares-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc,solana", DIVERSIFY_AUTH: "none" }));
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function stock(
  chain: ChainKey,
  address: string,
  ticker: string,
  provider: StockProvider = "xstocks",
  symbol = provider === "xstocks" ? `${ticker}x` : `${ticker}on`,
) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: ticker, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  app.store.setTokenStock(chain, address, { provider, ticker, isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null });
}
const count = (val: number, over: Record<string, unknown> = {}) => ({ end: "2026-10-17", val, filed: "2026-10-30", form: "10-Q", ...over });

interface World {
  prices?: Record<string, number | null>;
  counts?: Record<number, unknown[]>;
  status?: number;
}
const TICKERS = {
  0: { cik_str: 320193, ticker: "AAPL" },
  1: { cik_str: 1050446, ticker: "MSTR" },
  2: { cik_str: 1050446, ticker: "STRK" },
  3: { cik_str: 1067983, ticker: "BRK-B" },
  4: { cik_str: 5, ticker: "ABIB" },
};
/** The xStocks API and SEC EDGAR; DexScreener has no pair and DefiLlama no price. */
function world(w: World) {
  return mockFetch((raw) => {
    const url = new URL(raw);
    if (url.hostname === "api.xstocks.fi") {
      const symbol = decodeURIComponent(url.pathname.split("/")[5]!);
      if (w.status) return json({}, w.status);
      return w.prices && symbol in w.prices ? json({ quote: w.prices[symbol] }) : json({}, 404);
    }
    if (url.hostname === "www.sec.gov") return json(TICKERS);
    if (url.hostname === "data.sec.gov") {
      const cik = Number(/CIK(\d+)/.exec(raw)![1]);
      return w.counts?.[cik] ? json({ units: { shares: w.counts[cik] } }) : json({}, 404);
    }
    return url.hostname === "coins.llama.fi" ? json({ coins: {} }) : json([]);
  });
}
const service = (secContact?: string, sweepCatalog = true) =>
  new MarketDataService({
    store: app.store,
    bus: app.bus,
    chainEnabled: () => true,
    refreshDex: (chain, addresses, onError) => app.catalog.refreshMarket(chain, addresses, { background: true, onError }),
    secContact,
    sweepCatalog,
  });
const figures = (chain: ChainKey, n: number) => marketFigures(app.store.getToken(chain, evm(n))!);
const to = (fn: ReturnType<typeof mockFetch>, host: string) => requestedUrls(fn).filter((u) => new URL(u).hostname.endsWith(host));

describe("a stock's figures", () => {
  it("the share's price goes to every issuer's token of it, and the company's market cap is its share count times that price", async () => {
    stock("ethereum", evm(1), "AAPL");
    stock("bsc", evm(1), "AAPL", "ondo");
    const fetchMock = world({ prices: { AAPLx: 200 }, counts: { 320193: [count(14_000_000_000), count(15_000_000_000, { end: "2026-07-18" })] } });
    await service(CONTACT).tick();
    for (const chain of ["ethereum", "bsc"] as const) {
      expect(figures(chain, 1).price).toMatchObject({ value: 200, source: "xstocks", scope: "asset", asOf: new Date(T0).toISOString() });
      expect(figures(chain, 1).marketCap).toMatchObject({ value: 2_800_000_000_000, source: "sec-edgar" });
      expect(app.store.getToken(chain, evm(1))?.quote?.sharesAsOf).toBe("2026-10-17T00:00:00.000Z");
    }
    expect(to(fetchMock, "xstocks.fi")).toHaveLength(1);
    // The SEC gets the operator's contact as it was given, and nothing about this installation.
    const sec = fetchMock.mock.calls.filter(([u]) => String(u).includes("sec.gov")) as unknown as [string, RequestInit][];
    expect(sec).toHaveLength(2);
    for (const [, init] of sec) expect(init.headers).toEqual({ accept: "application/json", "user-agent": CONTACT });
  });

  it("without a contact SEC EDGAR is never asked, and the figure says that market caps are off", async () => {
    expect(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_AUTH: "none" }).secContact).toBeUndefined();
    expect(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_AUTH: "none", DIVERSIFY_SEC_CONTACT: " " }).secContact).toBeUndefined();
    stock("ethereum", evm(1), "AAPL");
    const fetchMock = world({ prices: { AAPLx: 200 } });
    await service().tick();
    expect(to(fetchMock, "sec.gov")).toEqual([]);
    expect(figures("ethereum", 1).marketCap).toMatchObject({ value: null, state: "cap_off" });
  });

  it("no market cap where it would be wrong: a fund, preferred shares, another country's listing, several share classes, a foreign filer", async () => {
    stock("ethereum", evm(1), "SPY");
    stock("ethereum", evm(2), "STRK");
    stock("ethereum", evm(3), "ABIB", "xstocks", "ABI.BEx");
    stock("ethereum", evm(4), "BRK.B");
    stock("ethereum", evm(5), "AAPL");
    const prices = { SPYx: 700, STRKx: 90, "ABI.BEx": 76, "BRK.Bx": 500, AAPLx: 200 };
    world({ prices, counts: { 1050446: [count(1e9)], 5: [count(1e9)], 320193: [count(1e9, { form: "20-F" })] } });
    const market = service(CONTACT);
    await market.tick();
    await market.tick();
    expect([1, 2, 3, 4, 5].map((n) => figures("ethereum", n).marketCap.state)).toEqual([
      "etf",
      "cap_unreported",
      "cap_unreported",
      "cap_unreported",
      "cap_unreported",
    ]);
    expect([1, 2, 3, 4, 5].map((n) => figures("ethereum", n).price.value)).toEqual([700, 90, 76, 500, 200]);
  });

  it("a failed or empty answer keeps the last price and its time", async () => {
    stock("ethereum", evm(1), "AAPL");
    world({ prices: { AAPLx: 200 } });
    const market = service(undefined);
    await market.tick();
    for (const w of [{ status: 503 }, { prices: { AAPLx: null } }]) {
      vi.setSystemTime(Date.now() + 4 * 60 * MIN);
      world(w);
      await market.tick();
      expect(figures("ethereum", 1).price).toMatchObject({ value: 200, asOf: new Date(T0).toISOString() });
    }
  });

  it("at the weekend a price is as of the last session, and is not asked for again until the next one", async () => {
    stock("ethereum", evm(1), "AAPL");
    const saturday = Date.parse("2026-12-19T17:00:00Z");
    vi.setSystemTime(saturday);
    const fetchMock = world({ prices: { AAPLx: 200 } });
    const market = service();
    await market.tick();
    const asOf = figures("ethereum", 1).price.asOf!;
    expect(asOf).toBe(new Date(lastPriced(saturday)).toISOString());
    // Friday's after-hours end at 20:00 in New York.
    expect(Math.abs(Date.parse(asOf) - Date.parse("2026-12-19T01:00:00Z"))).toBeLessThanOrEqual(MIN);
    vi.setSystemTime(saturday + 12 * 60 * MIN);
    await market.tick();
    expect(to(fetchMock, "xstocks.fi")).toHaveLength(1);
    vi.setSystemTime(T0);
    await market.tick();
    expect(to(fetchMock, "xstocks.fi")).toHaveLength(2);
  });

  it("overnight a price that has not moved keeps the session's time", async () => {
    stock("ethereum", evm(1), "AAPL");
    const evening = Date.parse("2026-12-22T00:30:00Z");
    vi.setSystemTime(evening);
    world({ prices: { AAPLx: 200 } });
    const market = service();
    await market.tick();
    vi.setSystemTime(evening + 4 * 60 * MIN);
    await market.tick();
    expect(figures("ethereum", 1).price.asOf).toBe(new Date(evening).toISOString());
    vi.setSystemTime(evening + 8 * 60 * MIN);
    world({ prices: { AAPLx: 201 } });
    await market.tick();
    expect(figures("ethereum", 1).price).toMatchObject({ value: 201, asOf: new Date(evening + 8 * 60 * MIN).toISOString() });
  });
});

describe("the reference price of stock buys", () => {
  it("is not touched: the figure on screen neither feeds it nor makes a closed market look open", async () => {
    stock("ethereum", evm(1), "AAPL");
    const before = app.store.getToken("ethereum", evm(1))!.stock;
    vi.setSystemTime(Date.parse("2026-12-19T17:00:00Z"));
    world({ prices: { AAPLx: 200 } });
    await service().tick();
    expect(figures("ethereum", 1).price.value).toBe(200);
    expect(app.store.getToken("ethereum", evm(1))!.stock).toEqual(before);
    world({ status: 503 });
    expect(await app.catalog.stockReference("ethereum", evm(1), { allowLastClose: true })).toBeNull();
    expect(await app.catalog.marketPrice("ethereum", evm(1))).toBeNull();
  });
});

describe("the pace of the xStocks API", () => {
  it("a buy's reference price never waits behind the figures", async () => {
    vi.useRealTimers();
    world({ prices: { AAPLx: 200 } });
    const started = Date.now();
    await Promise.all(Array.from({ length: 15 }, () => readXStockPrice("AAPLx", { ownPace: true })));
    await readXStockPrice("AAPLx", { minIntervalMs: 1_000 });
    expect(Date.now() - started).toBeLessThan(900);
  });
});

describe("the request budget", () => {
  it("a full catalog, everything due, for an hour: each provider within its budget, Jupiter and the chains never asked", async () => {
    app.store.transaction(() => {
      for (let n = 1; n <= 1_500; n++) stock((["ethereum", "bsc"] as const)[n % 2]!, evm(n), `T${n}`);
      for (let n = 2_001; n <= 4_000; n++)
        app.store.upsertTokenSeed({
          chain: "bsc",
          address: evm(n),
          symbol: "C",
          name: "C",
          decimals: 18,
          logoUrl: null,
          source: "t",
          verified: true,
          tags: [],
        });
    });
    const fetchMock = world({ prices: Object.fromEntries(Array.from({ length: 1_500 }, (_, i) => [`T${i + 1}x`, 10])) });
    const market = service(CONTACT);
    const perTick = {
      "api.dexscreener.com": MARKET_BUDGET.dexscreener,
      "coins.llama.fi": MARKET_BUDGET.defillama,
      "api.xstocks.fi": MARKET_BUDGET.xstocks,
      "sec.gov": MARKET_BUDGET.edgar,
    };
    const seen: Record<string, number> = {};
    for (let tick = 0; tick < 120; tick++) {
      vi.setSystemTime(T0 + tick * 30_000);
      fetchMock.mockClear();
      await market.tick();
      for (const url of requestedUrls(fetchMock)) {
        const host = new URL(url).hostname.replace(/^(www|data)\.sec/, "sec");
        seen[host] = (seen[host] ?? 0) + 1;
      }
      for (const [host, max] of Object.entries(perTick)) expect(to(fetchMock, host).length).toBeLessThanOrEqual(max);
    }
    expect(Object.keys(seen).sort()).toEqual(Object.keys(perTick).sort());
  }, 60_000);
});

describe("SEC EDGAR's answers", () => {
  it("maps a company's first ticker only", async () => {
    mockFetch(() => json({ ...TICKERS, 9: { bad: 1 } }));
    expect(await fetchEdgarTickers({ contact: CONTACT })).toEqual(
      new Map([
        ["AAPL", 320193],
        ["MSTR", 1050446],
        ["BRK-B", 1067983],
        ["ABIB", 5],
      ]),
    );
  });

  it("takes the newest count of a domestic report; an amended filing wins; old, future and malformed rows are left out", () => {
    const rows = [
      count(1),
      count(2, { form: "10-Q/A", filed: "2026-11-05" }),
      count(3, { end: "2025-12-31" }),
      count(4, { end: "2027-06-01" }),
      count(0),
      { end: "x" },
      null,
    ];
    expect(latestShares(rows, T0)).toEqual({ shares: 2, asOf: "2026-10-17T00:00:00.000Z" });
    expect(latestShares([count(3, { end: "2025-12-31" })], T0)).toBeNull();
  });
});
