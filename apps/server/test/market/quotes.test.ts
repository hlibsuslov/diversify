import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey, MarketQuote } from "@diversify/shared";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { MarketDataService } from "../../src/market/service.ts";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { QUOTES_SWEPT_KEY, TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch, requestedUrls } from "../tokens/mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const ETH_ON_BSC = "0x2170ed0880ac9a755fd29b2688956bd959f933f8";
const ETH_ON_SOL = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const LOOKALIKE = "0x3333333333333333333333333333333333333333";

const quote = (over: Partial<MarketQuote> = {}): MarketQuote => ({
  priceUsd: 3412.5,
  marketCapUsd: 4.1e11,
  volume24hUsd: 2.2e10,
  change24hPct: 1.8,
  scope: "asset",
  source: "coingecko",
  asOf: new Date().toISOString(),
  ...over,
});

function seed(store: Store, chain: ChainKey, address: string, symbol = "ETH") {
  store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
}

describe("asset quotes in the store", () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    seed(store, "bsc", ETH_ON_BSC);
    seed(store, "solana", ETH_ON_SOL);
    seed(store, "bsc", LOOKALIKE);
    store.setTokenRanks([
      { chain: "bsc", address: ETH_ON_BSC, rank: 2, coingeckoId: "ethereum" },
      { chain: "solana", address: ETH_ON_SOL, rank: 2, coingeckoId: "ethereum" },
    ]);
  });

  it("goes to every token of the asset on every chain, never to a look-alike by symbol", () => {
    expect(store.setAssetQuotes(new Map([["ethereum", quote()]]))).toBe(2);
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote).toMatchObject({ priceUsd: 3412.5, scope: "asset" });
    expect(store.getToken("solana", ETH_ON_SOL)?.quote?.marketCapUsd).toBe(4.1e11);
    expect(store.getToken("bsc", LOOKALIKE)?.quote).toBeNull();
    expect(store.getToken("bsc", ETH_ON_BSC)?.marketCheckedAt).toBeTruthy();
  });

  it("the list sorts by the figures it shows: a quoted token without a DEX pair sorts by its asset price and cap", () => {
    store.setAssetQuotes(new Map([["ethereum", quote()]]));
    const page = (sort: "price" | "marketCap" | "volume" | "change24h") =>
      store.queryTokens({ chain: "bsc", sort, limit: 10, offset: 0 }).items.map((t) => t.address);
    for (const sort of ["price", "marketCap", "volume", "change24h"] as const) expect(page(sort)[0]).toBe(ETH_ON_BSC);
  });

  it("a DEX refresh keeps the quote, and the volume shown is the chain's DEX volume", () => {
    store.setAssetQuotes(new Map([["ethereum", quote()]]));
    store.setTokenMarket("bsc", ETH_ON_BSC, {
      priceUsd: 3410,
      liquidityUsd: 9e7,
      volume24hUsd: 2.1e8,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: 1.7,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
    const t = store.getToken("bsc", ETH_ON_BSC)!;
    expect(t.quote?.priceUsd).toBe(3412.5);
    const row = store.db.prepare("SELECT price_usd, volume24h_usd, market_cap_usd FROM tokens WHERE chain = 'bsc' AND address = ?").get(ETH_ON_BSC);
    expect(row).toEqual({ price_usd: 3410, volume24h_usd: 2.1e8, market_cap_usd: 4.1e11 });
  });

  it("a token that leaves the asset (its CoinGecko id removed or changed) loses the asset's quote and the columns it set", () => {
    store.setAssetQuotes(new Map([["ethereum", quote()]]));
    store.setTokenRanks([{ chain: "solana", address: ETH_ON_SOL, rank: 2, coingeckoId: "ethereum" }]);
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote).toBeNull();
    expect(store.db.prepare("SELECT price_usd FROM tokens WHERE address = ?").get(ETH_ON_BSC)).toEqual({ price_usd: null });
    expect(store.getToken("solana", ETH_ON_SOL)?.quote?.priceUsd).toBe(3412.5);
    store.setTokenRanks([{ chain: "solana", address: ETH_ON_SOL, rank: 9, coingeckoId: "other-coin" }]);
    expect(store.getToken("solana", ETH_ON_SOL)?.quote).toBeNull();
  });

  it("a stock never takes a coin's quote, and turning into a stock drops a market cap that was not the company's", () => {
    store.setTokenMarket("bsc", LOOKALIKE, {
      priceUsd: 1,
      liquidityUsd: 1,
      volume24hUsd: 1,
      fdvUsd: null,
      marketCapUsd: 5e6,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date().toISOString(),
    });
    store.setTokenStock("bsc", LOOKALIKE, {
      provider: "ondo",
      ticker: "TSLA",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: null,
      referenceAt: null,
    });
    expect(store.db.prepare("SELECT market_cap_usd FROM tokens WHERE address = ?").get(LOOKALIKE)).toEqual({ market_cap_usd: null });
    store.setTokenStock("bsc", ETH_ON_BSC, {
      provider: "ondo",
      ticker: "ETHX",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: null,
      referenceAt: null,
    });
    store.setAssetQuotes(new Map([["ethereum", quote()]]));
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote).toBeNull();
  });

  it("a stored quote that no longer parses reads as none", () => {
    store.db.prepare('UPDATE tokens SET quote = \'{"priceUsd":"x"}\' WHERE address = ?').run(ETH_ON_BSC);
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote).toBeNull();
  });
});

describe("the CoinGecko sweep", () => {
  const pages = (url: string) => {
    const page = Number(new URL(url).searchParams.get("page"));
    return json(
      Array.from({ length: 250 }, (_, i) =>
        page === 1 && i === 1
          ? {
              id: "ethereum",
              symbol: "eth",
              name: "Ethereum",
              market_cap_rank: 2,
              current_price: 3400,
              market_cap: 4e11,
              total_volume: 2e10,
              price_change_percentage_24h: -0.5,
            }
          : { id: `c-${page}-${i}`, symbol: "c", name: "c", market_cap_rank: (page - 1) * 250 + i + 1, current_price: 1 },
      ),
    );
  };
  let store: Store;
  let service: MarketDataService;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    seed(store, "bsc", ETH_ON_BSC);
    store.setTokenRanks([{ chain: "bsc", address: ETH_ON_BSC, rank: 2, coingeckoId: "ethereum" }]);
    service = new MarketDataService({ store, bus: new EventBus(store), chainEnabled: (c) => c === "bsc", coingecko: { minIntervalMs: 0, retryDelayMs: 0 } });
  });

  it("writes the figures, then waits 30 minutes before asking again", async () => {
    const fetchMock = mockFetch(pages);
    expect(await service.sweepCoinGecko()).toBe(1);
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote).toMatchObject({ priceUsd: 3400, change24hPct: -0.5 });
    expect(await service.sweepCoinGecko()).toBe(0);
    expect(requestedUrls(fetchMock)).toHaveLength(4);
  });

  it("a failed sweep keeps the last figures", async () => {
    mockFetch(pages);
    await service.sweepCoinGecko();
    mockFetch(() => json({}, 500));
    expect(await service.sweepCoinGecko(true)).toBe(0);
    expect(store.getToken("bsc", ETH_ON_BSC)?.quote?.priceUsd).toBe(3400);
    expect(store.getKv(QUOTES_SWEPT_KEY)).toBeTruthy();
  });

  it("asks nothing when market data from lists is off or no ranked chain is on", async () => {
    const fetchMock = mockFetch(pages);
    const off = new MarketDataService({ store, bus: new EventBus(store), chainEnabled: (c) => c === "sepolia" });
    expect(await off.sweepCoinGecko(true)).toBe(0);
    store.updateSettings({ marketData: { ...store.getSettings().marketData, tokenLists: false } });
    expect(await service.sweepCoinGecko(true)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a DEX refresh", () => {
  it("marks the tokens it asked as checked when DexScreener answered, even with no pair; a failed request marks nothing", async () => {
    const store = new Store(openDb(":memory:"));
    seed(store, "bsc", LOOKALIKE);
    const catalog = new TokenCatalog(store, { enabled: () => true } as unknown as ChainRegistry, new EventBus(store));
    mockFetch(() => json({}, 429));
    await catalog.refreshMarket("bsc", [LOOKALIKE], { pools: false });
    expect(store.getToken("bsc", LOOKALIKE)?.marketCheckedAt).toBeNull();
    mockFetch(() => json([]));
    await catalog.refreshMarket("bsc", [LOOKALIKE], { pools: false });
    expect(store.getToken("bsc", LOOKALIKE)?.marketCheckedAt).toBeTruthy();
  });
});
