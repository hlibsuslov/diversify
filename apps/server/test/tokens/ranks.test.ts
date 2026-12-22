import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey, StockInfo } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.restoreAllMocks());

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const FAKE_USDC = "0xffffffffffffffffffffffffffffffffffffffff";
const NEW_TOKEN = "0x7777777777777777777777777777777777777777";
const NOT_A_TOKEN = "0x8888888888888888888888888888888888888888";
const BSC_ONLY = "0x9999999999999999999999999999999999999999";
const SOL_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

const query = (over: Partial<Parameters<Store["queryTokens"]>[0]> = {}) => ({ sort: "liquidity" as const, limit: 100, offset: 0, ...over });

function seed(store: Store, address: string, symbol: string, over: { chain?: ChainKey; verified?: boolean; liquidity?: number } = {}) {
  const chain = over.chain ?? "ethereum";
  store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "uniswap", verified: over.verified ?? false, tags: [] });
  if (over.liquidity !== undefined) {
    store.setTokenMarket(chain, address, {
      priceUsd: 1,
      liquidityUsd: over.liquidity,
      volume24hUsd: null,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date().toISOString(),
    });
  }
}

const stock = (provider: StockInfo["provider"], halted = false): StockInfo => ({
  provider,
  ticker: "TSLA",
  isin: null,
  halted,
  multiplier: null,
  referencePriceUsd: null,
  referenceAt: null,
});

describe("token ranks in the store", () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
  });

  it("ranks exactly the contracts given: verified, tagged, and a same-symbol token at another address stays unranked", () => {
    seed(store, USDC, "USDC");
    seed(store, FAKE_USDC, "USDC");

    const ranked = store.setTokenRanks([
      { chain: "ethereum", address: USDC, rank: 4, coingeckoId: "usd-coin" },
      { chain: "ethereum", address: NEW_TOKEN, rank: 9, coingeckoId: "not-in-catalog" },
    ]);

    expect(ranked).toBe(1);
    expect(store.getToken("ethereum", USDC)).toMatchObject({ rank: 4, verified: true, tags: ["top1000"], sources: ["uniswap", "coingecko"] });
    expect(store.getToken("ethereum", FAKE_USDC)).toMatchObject({ rank: null, verified: false, tags: [] });
    expect(store.getToken("ethereum", NEW_TOKEN)).toBeNull();
  });

  it("replaces the ranking: a token that dropped out loses its rank and tag", () => {
    seed(store, USDC, "USDC");
    seed(store, NEW_TOKEN, "NEW");
    store.setTokenRanks([{ chain: "ethereum", address: USDC, rank: 4, coingeckoId: "usd-coin" }]);
    store.setTokenRanks([{ chain: "ethereum", address: NEW_TOKEN, rank: 2, coingeckoId: "new" }]);

    expect(store.getToken("ethereum", USDC)).toMatchObject({ rank: null, tags: [] });
    expect(store.getToken("ethereum", NEW_TOKEN)).toMatchObject({ rank: 2, tags: ["top1000"] });
  });

  it("trusted = top 1000 or a non-halted xStocks / Ondo stock; sort=rank orders by CoinGecko rank, a stock by its company's", () => {
    const [top, mid, beyond, listed, xs, ondo, halted] = [1, 2, 3, 4, 5, 6, 7].map((n) => `0x${String(n).repeat(40)}`);
    seed(store, top!, "TOP", { liquidity: 10 });
    seed(store, mid!, "MID", { liquidity: 50_000 });
    seed(store, beyond!, "BEYOND");
    seed(store, listed!, "LISTED", { verified: true, liquidity: 9_000_000 });
    seed(store, xs!, "TSLAx", { verified: true, liquidity: 4_000 });
    seed(store, ondo!, "TSLAon", { verified: true, liquidity: 8_000 });
    seed(store, halted!, "HALTx", { verified: true, liquidity: 9_000 });
    store.setTokenRanks([
      { chain: "ethereum", address: mid!, rank: 50, coingeckoId: "mid" },
      { chain: "ethereum", address: top!, rank: 1, coingeckoId: "top" },
      { chain: "ethereum", address: beyond!, rank: 1001, coingeckoId: "beyond" },
    ]);
    store.setTokenStock("ethereum", xs!, stock("xstocks"));
    store.setTokenStock("ethereum", ondo!, stock("ondo"));
    store.setTokenStock("ethereum", halted!, stock("xstocks", true));

    const trusted = store.queryTokens(query({ chain: "ethereum", trusted: true, sort: "rank" }));
    // Tesla's market cap is 12th (STOCK_MARKET_CAP_RANK): between ranks 1 and 50; its two tokens tie and keep symbol order.
    expect(trusted.items.map((t) => t.symbol)).toEqual(["TOP", "TSLAon", "TSLAx", "MID"]);
    expect(trusted.total).toBe(4);
    expect(trusted.items.map((t) => t.rank)).toEqual([1, null, null, 50]);

    expect(store.queryTokens(query({ chain: "ethereum" })).total).toBe(7);
    expect(store.queryTokens(query({ chain: "ethereum", trusted: true, assetClass: "stock" })).items.map((t) => t.symbol)).toEqual(["TSLAon", "TSLAx"]);
  });
});

describe("TokenCatalog.syncRanks", () => {
  const filler = Array.from({ length: 245 }, (_, i) => ({ id: `filler-${i}`, symbol: `f${i}`, name: `Filler ${i}`, market_cap_rank: 100 + i }));
  const markets = [
    {
      id: "usd-coin",
      symbol: "usdc",
      name: "USDC",
      market_cap_rank: 4,
      current_price: 1.0001,
      market_cap: 7.6e10,
      total_volume: 9e9,
      price_change_percentage_24h: 0.01,
    },
    { id: "newcoin", symbol: "new", name: "New", market_cap_rank: 10 },
    { id: "notatoken", symbol: "nat", name: "Not a token", market_cap_rank: 11 },
    { id: "bsc-coin", symbol: "bsc", name: "BSC only", market_cap_rank: 12 },
    { id: "jupiter", symbol: "jup", name: "Jupiter", market_cap_rank: 13 },
    ...filler,
  ];
  const coinList = [
    { id: "usd-coin", platforms: { ethereum: USDC.toUpperCase().replace("0X", "0x") } },
    { id: "newcoin", platforms: { ethereum: NEW_TOKEN } },
    { id: "notatoken", platforms: { ethereum: NOT_A_TOKEN } },
    { id: "bsc-coin", platforms: { "binance-smart-chain": BSC_ONLY } },
    { id: "jupiter", platforms: { solana: SOL_MINT } },
  ];

  let store: Store;
  let metaReads: string[];
  let catalog: TokenCatalog;
  let ranksOk: boolean;
  let fetchMock: ReturnType<typeof mockFetch>;

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    metaReads = [];
    ranksOk = true;
    const driver = {
      isValidAddress: () => true,
      getTokenMeta: async (address: string) => {
        metaReads.push(address);
        if (address === NOT_A_TOKEN) throw new Error("decimals() failed");
        return { address, symbol: "NEW", name: "New token", decimals: 6 };
      },
    };
    const chains = { enabled: (c: ChainKey) => c === "ethereum" || c === "solana", get: () => driver } as unknown as ChainRegistry;
    catalog = new TokenCatalog(store, chains, new EventBus(store), { coingecko: { minIntervalMs: 0, retryDelayMs: 0, top: 250 } });
    fetchMock = mockFetch((url) => {
      if (!ranksOk) return json({}, 500);
      return url.includes("/coins/markets") ? json(markets) : json(coinList);
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    seed(store, USDC, "USDC", { verified: false });
    seed(store, FAKE_USDC, "USDC");
    seed(store, SOL_MINT, "JUP", { chain: "solana", verified: true });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("ranks canonical contracts, adds missing ones from on-chain metadata and skips disabled chains and non-tokens", async () => {
    expect(await catalog.syncRanks()).toBe(3);

    expect(store.getToken("ethereum", USDC)).toMatchObject({ rank: 4, verified: true });
    expect(store.getToken("ethereum", FAKE_USDC)).toMatchObject({ rank: null, verified: false });
    expect(store.getToken("solana", SOL_MINT)?.rank).toBe(13);
    expect(store.getToken("ethereum", NEW_TOKEN)).toMatchObject({ rank: 10, decimals: 6, verified: true, tags: ["top1000"] });
    expect(store.getToken("ethereum", NOT_A_TOKEN)).toBeNull();
    expect(store.getToken("bsc", BSC_ONLY)).toBeNull();
    expect(metaReads.sort()).toEqual([NEW_TOKEN, NOT_A_TOKEN]);
  });

  it("keeps the figures of the ranking it downloaded: each ranked token gets its asset's price, cap, volume and change", async () => {
    await catalog.syncRanks();
    expect(store.getToken("ethereum", USDC)?.quote).toMatchObject({
      priceUsd: 1.0001,
      marketCapUsd: 7.6e10,
      volume24hUsd: 9e9,
      scope: "asset",
      source: "coingecko",
    });
    expect(store.getToken("ethereum", FAKE_USDC)?.quote).toBeNull();
    // Coins without a price in the response carry none.
    expect(store.getToken("solana", SOL_MINT)?.quote).toBeNull();
  });

  it("syncs at most once a day unless forced", async () => {
    await catalog.syncRanks();
    const requests = requestedUrls(fetchMock).length;

    expect(await catalog.syncRanks()).toBe(0);
    expect(requestedUrls(fetchMock)).toHaveLength(requests);

    expect(await catalog.syncRanks({ force: true })).toBe(3);
    expect(requestedUrls(fetchMock)).toHaveLength(requests * 2);
  });

  it("keeps the previous ranks and warns when CoinGecko fails", async () => {
    await catalog.syncRanks();
    ranksOk = false;

    expect(await catalog.syncRanks({ force: true })).toBe(0);
    expect(store.getToken("ethereum", USDC)?.rank).toBe(4);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Market-cap ranks not updated"));
  });

  it("a short market page or a coin list without contracts is a failed read: the ranks stay and the sync counts as not done", async () => {
    await catalog.syncRanks();
    const syncedAt = store.getKv("tokens.ranksSyncedAt");
    const answers: [unknown, unknown][] = [
      [markets.slice(0, 125), coinList],
      [markets, coinList.map(({ id }) => ({ id }))],
      // One chain's platform key gone: the other chain alone is not the ranking.
      [markets, coinList.filter((c) => !("solana" in c.platforms))],
    ];
    for (const [page, list] of answers) {
      vi.unstubAllGlobals();
      mockFetch((url) => (url.includes("/coins/markets") ? json(page) : json(list)));
      expect(await catalog.syncRanks({ force: true })).toBe(0);
      expect(store.getToken("ethereum", USDC)).toMatchObject({ rank: 4, coingeckoId: "usd-coin" });
      expect(store.getToken("solana", SOL_MINT)?.rank).toBe(13);
      expect(store.getKv("tokens.ranksSyncedAt")).toBe(syncedAt);
      expect(store.getKv("tokens.ranksTop")).toBeNull(); // not kept for the next run either
    }
  });

  it("makes no request when no ranked chain is enabled", async () => {
    const idle = new TokenCatalog(store, { enabled: () => false } as unknown as ChainRegistry, new EventBus(store));
    expect(await idle.syncRanks()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
