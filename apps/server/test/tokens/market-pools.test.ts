import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { json, mockFetch, requestedUrls } from "./mockFetch.ts";

// The catalog's market refresh: pool sums arrive with the market data, and a refresh that can't read them keeps the last sums.

const XAUT = "0x68749665ff8d2d112fa859aa293f07a622782f38";
const USDT = { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", name: "Tether USD", symbol: "USDT" };
const pool = (n: number, usd: number) => ({
  chainId: "ethereum",
  dexId: "uniswap",
  url: `https://dexscreener.com/ethereum/pool${n}`,
  pairAddress: `0x${n.toString(16).padStart(40, "0")}`,
  baseToken: { address: "0x68749665FF8D2d112Fa859AA293F07A622782F38", name: "Tether Gold", symbol: "XAUt" },
  quoteToken: USDT,
  priceUsd: "3691.63",
  volume: { h24: 1_000 },
  liquidity: { usd },
});

let dir: string;
let app: App;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-market-pools-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.upsertTokenSeed({
    chain: "ethereum",
    address: XAUT,
    symbol: "XAUt",
    name: "Tether Gold",
    decimals: 6,
    logoUrl: null,
    source: "test",
    verified: true,
    tags: [],
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("TokenCatalog.refreshMarket", () => {
  it("stores the pool sums with the market data, and keeps them when a later pool list can't be read or isn't asked for", async () => {
    let poolListStatus = 200;
    const fetchMock = mockFetch((url) =>
      url.includes("/token-pairs/v1/") ? json([pool(1, 1_000_000), pool(2, 250_000)], poolListStatus) : json([pool(1, 1_000_000)]),
    );

    await app.catalog.refreshMarket("ethereum", [XAUT]);
    expect(requestedUrls(fetchMock).map((u) => u.split("/").slice(3, 5).join("/"))).toEqual(["tokens/v1", "prices/current", "token-pairs/v1"]);
    expect(app.store.getToken("ethereum", XAUT)?.market).toMatchObject({ liquidityUsd: 1_000_000, poolsUsd: 1_250_000, poolCount: 2 });

    // The pool list fails: the market is refreshed (price, volume), the last sums stay.
    poolListStatus = 500;
    fetchMock.mockClear();
    await app.catalog.refreshMarket("ethereum", [XAUT]);
    expect(app.store.getToken("ethereum", XAUT)?.market).toMatchObject({ poolsUsd: 1_250_000, poolCount: 2 });

    // A price on the buying path reads no pool lists at all.
    fetchMock.mockClear();
    await app.catalog.marketPrice("ethereum", XAUT, 0);
    expect(requestedUrls(fetchMock)).toHaveLength(1);
    expect(requestedUrls(fetchMock)[0]).toContain("/tokens/v1/");
    expect(app.store.getToken("ethereum", XAUT)?.market).toMatchObject({ poolsUsd: 1_250_000, poolCount: 2 });
  });

  it("everyone who needs a price that is due waits for one request", async () => {
    const fetchMock = mockFetch(() => json([pool(1, 1_000_000)]));
    const prices = await Promise.all([XAUT, XAUT.toLowerCase(), XAUT].map((a) => app.catalog.marketPrice("ethereum", a, 0)));
    expect(new Set(prices).size).toBe(1);
    expect(prices[0]).not.toBeNull();
    const asked = () => requestedUrls(fetchMock).filter((u) => u.includes("/tokens/v1/")).length;
    expect(asked()).toBe(1);
    // Asked again once answered: the next reader who finds it due sends its own request.
    await app.catalog.marketPrice("ethereum", XAUT, 0);
    expect(asked()).toBe(2);
  });
});
