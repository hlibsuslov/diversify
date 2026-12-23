import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketFigures, type ChainKey } from "@diversify/shared";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { MarketStore } from "../../src/db/market-store.ts";
import { PriceService } from "../../src/engine/prices.ts";
import { MARKET_BUDGET, MarketDataService, type MarketDataDeps } from "../../src/market/service.ts";
import { fetchMarketData } from "../../src/tokens/providers/dexscreener.ts";
import { json, mockFetch, requestedUrls } from "../tokens/mockFetch.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-21T15:00:00Z");
const evm = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
/** Any Solana mint works here: only its shape is checked. */
const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

let dir: string;
let app: App;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-refresh-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc,solana", DIVERSIFY_AUTH: "none" }));
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function seed(chain: ChainKey, address: string, symbol = "TKN") {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
}
const USD: Record<string, string> = {
  ethereum: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  bsc: "0x55d398326f99059fF775485246999027B3197955",
  solana: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};
const pair = (chainId: string, address: string, over: Record<string, unknown> = {}) => ({
  chainId,
  baseToken: { address, name: "T", symbol: "T" },
  quoteToken: { address: USD[chainId], name: "Dollar", symbol: "USD" },
  priceUsd: "2.5",
  volume: { h24: 1000 },
  liquidity: { usd: 50_000 },
  ...over,
});
/** DexScreener with a pair for every token asked. */
const dex = (over: Record<string, unknown> = {}) =>
  mockFetch((url) => {
    const [chain, list] = new URL(url).pathname.split("/").slice(3) as [string, string];
    return json(list.split(",").map((a) => pair(chain, a, over)));
  });
/** DexScreener's batch requests; what checks their prices (DefiLlama, a token's own pools) is another matter. */
const batches = (fn: ReturnType<typeof mockFetch>) => requestedUrls(fn).filter((u) => u.includes("/tokens/v1/"));
const asked = (fn: ReturnType<typeof mockFetch>) => batches(fn).map((u) => new URL(u).pathname.split("/").slice(3) as [string, string]);
const service = (over: Partial<MarketDataDeps> = {}) =>
  new MarketDataService({
    store: app.store,
    bus: app.bus,
    chainEnabled: () => true,
    refreshDex: (chain, addresses, onError, lists) => app.catalog.refreshMarket(chain, addresses, { background: true, onError, lists }),
    ...over,
  });

describe("the order of refresh", () => {
  it("held, then baskets, then the watchlist, then what a page shows, then the catalog, 30 tokens a request", async () => {
    for (let n = 1; n <= 200; n++) seed("ethereum", evm(n));
    app.store.db
      .prepare("INSERT INTO baskets (id, name, chain, config, created_at, updated_at) VALUES ('b', 'B', 'ethereum', ?, '', '')")
      .run(JSON.stringify({ items: [{ token: evm(150), weightBps: 10_000, alternatives: [evm(151)] }] }));
    new MarketStore(app.store).watch([{ chain: "ethereum", address: evm(160) }]);
    const market = service();
    market.noteVisible([{ chain: "ethereum", address: evm(170) }]);
    const fetchMock = dex();
    await market.tick();
    const calls = asked(fetchMock);
    expect(calls).toHaveLength(MARKET_BUDGET.dexscreener);
    expect(calls[0]![1].split(",").slice(0, 4)).toEqual([evm(150), evm(151), evm(160), evm(170)]);
    expect(calls.every(([, list]) => list.split(",").length === 30)).toBe(true);
    // The next round goes on with the rest; nothing is asked twice before it is due.
    await market.tick();
    await market.tick();
    expect(new Set(asked(fetchMock).flatMap(([, l]) => l.split(","))).size).toBe(200);
    expect(asked(fetchMock).flatMap(([, l]) => l.split(","))).toHaveLength(200);
  });

  it("a basket token is asked again after 5 minutes, a followed one after 10, the catalog after 6 hours", async () => {
    for (const n of [1, 2, 3]) seed("bsc", evm(n));
    app.store.patchToken("bsc", evm(2), { favorite: true });
    app.store.db
      .prepare("INSERT INTO baskets (id, name, chain, config, created_at, updated_at) VALUES ('b', 'B', 'bsc', ?, '', '')")
      .run(JSON.stringify({ items: [{ token: evm(1), weightBps: 10_000 }] }));
    const market = service();
    const fetchMock = dex();
    const at = async (ms: number) => {
      vi.setSystemTime(T0 + ms);
      fetchMock.mockClear();
      await market.tick();
      return asked(fetchMock).flatMap(([, l]) => l.split(","));
    };
    expect(await at(0)).toEqual([evm(1), evm(2), evm(3)]);
    expect(await at(4 * MIN)).toEqual([]);
    expect(await at(5 * MIN)).toEqual([evm(1)]);
    expect(await at(10 * MIN)).toEqual([evm(1), evm(2)]);
    expect(await at(6 * 60 * MIN)).toEqual([evm(1), evm(2), evm(3)]);
  });

  it("CoinGecko's sweep doesn't pass for DexScreener's answer: a ranked token's pair is still refreshed", async () => {
    seed("ethereum", evm(1));
    app.store.setTokenRanks([{ chain: "ethereum", address: evm(1), rank: 5, coingeckoId: "x" }]);
    app.store.setAssetQuotes(
      new Map([["x", { priceUsd: 1, marketCapUsd: 1, volume24hUsd: 1, change24hPct: 1, scope: "asset", source: "coingecko", asOf: new Date().toISOString() }]]),
    );
    const fetchMock = dex();
    await service().tick();
    expect(asked(fetchMock)).toEqual([["ethereum", evm(1)]]);
  });

  it("an on-demand run leaves the rest of the catalog alone", async () => {
    seed("ethereum", evm(1));
    seed("ethereum", evm(2));
    const market = service({ sweepCatalog: false });
    market.noteVisible([{ chain: "ethereum", address: evm(2) }]);
    const fetchMock = dex();
    await market.tick();
    expect(asked(fetchMock)).toEqual([["ethereum", evm(2)]]);
  });
});

describe("tokens without a DEX pair", () => {
  const at = Math.floor(T0 / 1000) - 600;
  const llama = (coins: Record<string, unknown>, status = 200) => mockFetch((url) => (url.includes("dexscreener") ? json([]) : json({ coins }, status)));

  it("are priced by DefiLlama, as of its own time; a price it is not sure of is left out", async () => {
    for (const n of [1, 2, 3]) seed("ethereum", evm(n));
    const fetchMock = llama({
      [`ethereum:${evm(1)}`]: { price: 0.5, timestamp: at, confidence: 0.99 },
      [`ethereum:${evm(2)}`]: { price: 7, timestamp: at, confidence: 0.5 },
    });
    await service().tick();
    expect(requestedUrls(fetchMock).at(-1)).toBe(`https://coins.llama.fi/prices/current/${[1, 2, 3].map((n) => `ethereum:${evm(n)}`).join(",")}`);
    const f = marketFigures(app.store.getToken("ethereum", evm(1))!);
    expect(f.price).toMatchObject({ value: 0.5, source: "defillama", scope: "token", asOf: new Date(at * 1000).toISOString() });
    expect(f.volume).toMatchObject({ value: null, state: "none" });
    for (const n of [2, 3]) expect(marketFigures(app.store.getToken("ethereum", evm(n))!).price.state).toBe("none");
  });

  it("an asset's own quote is not asked for again, nor replaced; a failure is retried and takes nothing away", async () => {
    for (const n of [1, 2]) seed("ethereum", evm(n));
    app.store.setTokenRanks([{ chain: "ethereum", address: evm(1), rank: 5, coingeckoId: "x" }]);
    const quote = {
      priceUsd: 1,
      marketCapUsd: 1,
      volume24hUsd: 1,
      change24hPct: 1,
      scope: "asset",
      source: "coingecko",
      asOf: new Date(T0).toISOString(),
    } as const;
    app.store.setAssetQuotes(new Map([["x", quote]]));
    app.store.setTokenQuotes([{ chain: "ethereum", address: evm(1), quote: { ...quote, scope: "token", source: "defillama", priceUsd: 9 } }]);
    expect(app.store.getToken("ethereum", evm(1))?.quote?.priceUsd).toBe(1);
    const market = service();
    llama({}, 503);
    await market.tick();
    vi.setSystemTime(T0 + 3 * MIN);
    const fetchMock = llama({ [`ethereum:${evm(2)}`]: { price: 3, timestamp: at, confidence: 1 } });
    await market.tick();
    expect(requestedUrls(fetchMock)).toEqual([`https://coins.llama.fi/prices/current/ethereum:${evm(2)}`]);
    expect(app.store.getToken("ethereum", evm(2))?.quote?.priceUsd).toBe(3);
  });

  it("DefiLlama's price is for show: no buy is checked against it", async () => {
    seed("ethereum", evm(1));
    llama({ [`ethereum:${evm(1)}`]: { price: 0.5, timestamp: at, confidence: 1 } });
    await service().tick();
    const prices = new PriceService(app.catalog);
    expect(await prices.priceUsd("ethereum", evm(1))).toBeNull();
    expect(await prices.limitValueUsd("ethereum", evm(1), 10n ** 18n)).toBeNull();
  });
});

describe("a failed or partial answer", () => {
  it("keeps the old figures and their time, says so once, and leaves the provider alone for a while", async () => {
    seed("ethereum", evm(1));
    dex();
    const market = service();
    await market.tick();
    vi.setSystemTime(T0 + 7 * 60 * MIN);
    const down = mockFetch(() => json({}, 429));
    await market.tick();
    await market.tick();
    expect(down).toHaveBeenCalledTimes(1);
    const t = app.store.getToken("ethereum", evm(1))!;
    expect(marketFigures(t).price).toMatchObject({ value: 2.5, asOf: new Date(T0).toISOString() });
    expect(app.store.listEvents({ type: "market.data", limit: 10 })).toHaveLength(1);
  });

  it("a pair that came without a price takes nothing away", async () => {
    seed("ethereum", evm(1));
    dex();
    const market = service();
    await market.tick();
    vi.setSystemTime(T0 + 7 * 60 * MIN);
    dex({ priceUsd: null });
    await market.tick();
    expect(app.store.getToken("ethereum", evm(1))?.market).toMatchObject({ priceUsd: 2.5, updatedAt: new Date(T0).toISOString() });
  });

  it("tokens whose request failed don't hold up the others", async () => {
    seed("ethereum", evm(1));
    seed("solana", MINT);
    const market = service();
    mockFetch((url) => (url.includes("/ethereum/") ? json({ not: "a list" }) : json([pair("solana", MINT)])));
    await market.tick();
    vi.setSystemTime(T0 + 3 * MIN);
    await market.tick();
    expect(app.store.getToken("solana", MINT)?.market?.priceUsd).toBe(2.5);
    expect(app.store.getToken("ethereum", evm(1))?.marketCheckedAt).toBeNull();
  });
});

describe("the prices buys are checked against", () => {
  const STALE = 16 * MIN;

  it("a refresh that failed, or found no pair, leaves an old price old: a limit doesn't count on it", async () => {
    seed("ethereum", evm(1));
    const prices = new PriceService(app.catalog);
    dex();
    await service().tick();
    expect(await prices.limitValueUsd("ethereum", evm(1), 10n ** 18n)).toBe(2.5);
    for (const answer of [() => json({}, 503), () => json([]), () => json([pair("ethereum", evm(1), { priceUsd: null })])]) {
      vi.setSystemTime(Date.now() + STALE);
      mockFetch(answer);
      app.store.patchToken("ethereum", evm(1), { favorite: true });
      await service().tick();
      expect(app.catalog.marketReadAt("ethereum", evm(1))).toBe(T0);
    }
    // The buying path's own request fails too: the last price is known, and too old to count on.
    mockFetch(() => json({}, 503));
    expect(await prices.priceUsd("ethereum", evm(1))).toBe(2.5);
    expect(await prices.limitValueUsd("ethereum", evm(1), 10n ** 18n)).toBeNull();
  });

  it("CoinGecko's quote never becomes the price a buy is checked against, nor its age", async () => {
    seed("ethereum", evm(1));
    app.store.setTokenRanks([{ chain: "ethereum", address: evm(1), rank: 5, coingeckoId: "x" }]);
    app.store.setAssetQuotes(
      new Map([
        ["x", { priceUsd: 99, marketCapUsd: 1, volume24hUsd: 1, change24hPct: 1, scope: "asset", source: "coingecko", asOf: new Date().toISOString() }],
      ]),
    );
    mockFetch(() => json({}, 503));
    expect(await new PriceService(app.catalog).priceUsd("ethereum", evm(1))).toBeNull();
    expect(app.catalog.marketReadAt("ethereum", evm(1))).toBeNull();
  });

  it("the refresh takes no slot of the pace buys share: a buy's price waits exactly as long without it", async () => {
    vi.useRealTimers();
    mockFetch(() => json([]));
    const background = () => fetchMarketData("ethereum", [evm(1)], { ownPace: true });
    const buy = () => fetchMarketData("ethereum", [evm(2)], { minIntervalMs: 400 });
    await buy();
    const started = Date.now();
    await Promise.all(Array.from({ length: 10 }, background));
    expect(Date.now() - started).toBeLessThan(200);
    await buy();
    expect(Date.now() - started).toBeLessThan(700);
  });
});
