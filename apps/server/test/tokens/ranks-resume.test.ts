import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch, requestedUrls } from "./mockFetch.ts";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const NEW_TOKEN = "0x7777777777777777777777777777777777777777";

const filler = Array.from({ length: 248 }, (_, i) => ({ id: `filler-${i}`, symbol: `f${i}`, name: `Filler ${i}`, market_cap_rank: 100 + i }));
const markets = [
  { id: "usd-coin", symbol: "usdc", name: "USDC", market_cap_rank: 4 },
  { id: "newcoin", symbol: "new", name: "New", market_cap_rank: 10 },
  ...filler,
];
const coinList = [
  { id: "usd-coin", platforms: { ethereum: USDC } },
  { id: "newcoin", platforms: { ethereum: NEW_TOKEN } },
];

let store: Store;
let catalog: TokenCatalog;
let fetchMock: ReturnType<typeof mockFetch>;
let coingeckoUp: boolean;
let metaReads: string[];
const HOUR = 3_600_000;

function build(ranksTtlMs?: number) {
  const driver = {
    isValidAddress: () => true,
    getTokenMeta: async (address: string) => {
      metaReads.push(address);
      return { address, symbol: "NEW", name: "New token", decimals: 6 };
    },
  };
  const chains = { enabled: (c: ChainKey) => c === "ethereum", get: () => driver } as unknown as ChainRegistry;
  return new TokenCatalog(store, chains, new EventBus(store), {
    coingecko: { minIntervalMs: 0, retryDelayMs: 0, top: 250 },
    ...(ranksTtlMs && { ranksTtlMs }),
  });
}

const coingeckoRequests = () => requestedUrls(fetchMock).filter((u) => u.includes("coingecko")).length;

// One clock for the whole file, only ever moving forward: CoinGecko's request pacer is module state and remembers its last slot.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  store = new Store(openDb(":memory:"));
  metaReads = [];
  coingeckoUp = true;
  fetchMock = mockFetch((url) => {
    if (!coingeckoUp) return json({}, 500);
    return url.includes("/coins/markets") ? json(markets) : json(coinList);
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  store.upsertTokenSeed({
    chain: "ethereum",
    address: USDC,
    symbol: "USDC",
    name: "USDC",
    decimals: 6,
    logoUrl: null,
    source: "uniswap",
    verified: false,
    tags: [],
  });
  catalog = build();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("market-cap ranks survive an interrupted sync", () => {
  it("a run that stops before the ranks are applied resumes from the downloaded ranking, without downloading it again", async () => {
    vi.spyOn(store, "setTokenRanks").mockImplementationOnce(() => {
      throw new Error("container stopped");
    });
    expect(await catalog.syncRanks()).toBe(0);
    const downloaded = coingeckoRequests();
    expect(downloaded).toBeGreaterThan(0);
    expect(store.getKv("tokens.ranksSyncedAt")).toBeNull(); // not finished

    // Next start: the ranking is reused, the missing token is already known, the ranks land.
    catalog = build();
    expect(await catalog.syncRanks({ now: true })).toBe(2);
    expect(coingeckoRequests()).toBe(downloaded);
    expect(store.getToken("ethereum", USDC)?.rank).toBe(4);
    expect(store.getToken("ethereum", NEW_TOKEN)?.rank).toBe(10);
    expect(metaReads).toEqual([NEW_TOKEN]); // read once, not again on the resumed run
    expect(store.getKv("tokens.ranksSyncedAt")).not.toBeNull();
    expect(store.getKv("tokens.ranksTop")).toBeNull(); // the cache is dropped once the sync is complete
  });

  it("a forced sync always downloads again", async () => {
    vi.spyOn(store, "setTokenRanks").mockImplementationOnce(() => {
      throw new Error("container stopped");
    });
    await catalog.syncRanks();
    const downloaded = coingeckoRequests();
    await catalog.syncRanks({ force: true });
    expect(coingeckoRequests()).toBe(downloaded * 2);
  });

  it("a stale downloaded ranking is not reused", async () => {
    vi.spyOn(store, "setTokenRanks").mockImplementationOnce(() => {
      throw new Error("container stopped");
    });
    await catalog.syncRanks();
    const downloaded = coingeckoRequests();
    vi.setSystemTime(Date.now() + 25 * HOUR);
    catalog = build();
    await catalog.syncRanks();
    expect(coingeckoRequests()).toBe(downloaded * 2);
  });
});

describe("a failed download is tried again soon, with growing pauses", () => {
  /** Whether a call `minutes` after now asks CoinGecko. */
  const asksAfter = async (minutes: number, opts?: { now: boolean }) => {
    vi.setSystemTime(Date.now() + minutes * 60_000);
    const before = coingeckoRequests();
    await catalog.syncRanks(opts);
    return coingeckoRequests() > before;
  };

  it("after 5 minutes, then 10, 20 ... and never more than 6 hours; the first good read starts over", async () => {
    coingeckoUp = false;
    expect(await asksAfter(0)).toBe(true);
    expect(await asksAfter(4)).toBe(false);
    expect(await asksAfter(1)).toBe(true); // 2nd failure
    expect(await asksAfter(9)).toBe(false);
    expect(await asksAfter(1)).toBe(true); // 3rd
    for (let i = 0; i < 6; i++) expect(await asksAfter(6 * 60)).toBe(true);
    expect(await asksAfter(5 * 60)).toBe(false);

    coingeckoUp = true;
    vi.setSystemTime(Date.now() + HOUR);
    expect(await catalog.syncRanks()).toBe(2);
    coingeckoUp = false;
    vi.setSystemTime(Date.now() + 25 * HOUR);
    await catalog.syncRanks();
    expect(await asksAfter(5)).toBe(true);
  });

  it("a restart and the owner's Sync don't wait for the pause, only for a minute after the last try", async () => {
    coingeckoUp = false;
    for (let i = 0; i < 5; i++) await asksAfter(6 * 60);
    catalog = build();
    expect(await asksAfter(0.5, { now: true })).toBe(false);
    expect(await asksAfter(0.5, { now: true })).toBe(true);
    coingeckoUp = true;
    expect(await asksAfter(1, { now: true })).toBe(true);
    expect(store.getToken("ethereum", USDC)?.rank).toBe(4);
    expect(await asksAfter(1, { now: true })).toBe(false); // fresh: Sync downloads nothing
  });

  it("a forced sync ignores the pause", async () => {
    coingeckoUp = false;
    await catalog.syncRanks();
    coingeckoUp = true;
    expect(await catalog.syncRanks({ force: true })).toBe(2);
  });
});

describe("how often the ranks are refreshed", () => {
  it("daily by default, weekly when the catalog is given a longer TTL (on-demand mode)", async () => {
    await catalog.syncRanks();
    vi.setSystemTime(Date.now() + 25 * HOUR);
    const before = coingeckoRequests();
    await catalog.syncRanks();
    expect(coingeckoRequests()).toBeGreaterThan(before);

    const weekly = build(7 * 24 * HOUR);
    const mark = coingeckoRequests();
    vi.setSystemTime(Date.now() + 25 * HOUR);
    expect(await weekly.syncRanks()).toBe(0);
    expect(coingeckoRequests()).toBe(mark);
    vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
    await weekly.syncRanks();
    expect(coingeckoRequests()).toBeGreaterThan(mark);
  });
});

describe("tokenized-stock lists at start-up", () => {
  const boot = (stocksCalls: { n: number }) => {
    mockFetch((url) => {
      if (url.includes("xstocks") || url.includes("ondo") || url.includes("jup.ag")) {
        stocksCalls.n++;
        return json({}, 500);
      }
      return json({}, 500);
    });
    return new TokenCatalog(store, { enabled: () => false } as unknown as ChainRegistry, new EventBus(store));
  };

  it("keeps trying while the providers return nothing, but stops after a sync that did get their lists", async () => {
    const calls = { n: 0 };
    const failing = boot(calls);
    await failing.bootstrap();
    const first = calls.n;
    expect(first).toBeGreaterThan(0);
    await failing.bootstrap();
    expect(calls.n).toBe(first * 2); // nothing stored, nothing stamped: tried again

    store.setKv("tokens.stocksSyncedAt", new Date().toISOString());
    await failing.bootstrap();
    expect(calls.n).toBe(first * 2); // a recent sync that got data: not repeated at every start
    vi.setSystemTime(Date.now() + 8 * 24 * HOUR);
    await failing.bootstrap();
    expect(calls.n).toBeGreaterThan(first * 2);
  });
});
