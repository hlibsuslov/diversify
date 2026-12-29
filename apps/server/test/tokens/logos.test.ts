import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { closeDb, openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/db/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch } from "./mockFetch.ts";

afterEach(() => vi.restoreAllMocks());

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_BSC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const FAKE_USDC = "0xffffffffffffffffffffffffffffffffffffffff";
const TSLAX_SOL = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const TSLAX_ETH = "0xc9d0dd3dff7ef6aa2c5c5bcb1cd2a1b1e5f0d1b3";

function seed(store: Store, chain: ChainKey, address: string, symbol: string, source: string, logoUrl: string | null) {
  return store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl, source, verified: true, tags: [] });
}
const bySource = (rows: { source: string; url: string }[]) => Object.fromEntries(rows.map((r) => [r.source, r.url]));

describe("the logo each source gives a token", () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
  });

  it("keeps one URL per source, so a better source is never hidden behind the first one that listed the token", () => {
    seed(store, "solana", TSLAX_SOL, "TSLAx", "jupiter", "https://cdn.test/jupiter.png");
    seed(store, "solana", TSLAX_SOL, "TSLAx", "xstocks", "https://cdn.test/xstocks.png");

    expect(bySource(store.tokenLogos("solana", TSLAX_SOL))).toEqual({ jupiter: "https://cdn.test/jupiter.png", xstocks: "https://cdn.test/xstocks.png" });
    // The catalog's own logoUrl stays what it always was: the first one given.
    expect(store.getToken("solana", TSLAX_SOL)?.logoUrl).toBe("https://cdn.test/jupiter.png");
  });

  it("replaces a source's URL when that source gives a new one, and ignores a seed without a logo", () => {
    seed(store, "ethereum", USDC, "USDC", "uniswap", "https://cdn.test/old.png");
    seed(store, "ethereum", USDC, "USDC", "uniswap", "https://cdn.test/new.png");
    seed(store, "ethereum", USDC, "USDC", "uniswap", null);
    seed(store, "ethereum", FAKE_USDC, "USDC", "uniswap", null);

    expect(store.tokenLogos("ethereum", USDC)).toEqual([{ source: "uniswap", url: "https://cdn.test/new.png" }]);
    expect(store.tokenLogos("ethereum", FAKE_USDC)).toEqual([]);
  });

  it("records the CoinGecko image of a ranked contract, and of no other", () => {
    seed(store, "ethereum", USDC, "USDC", "uniswap", null);
    seed(store, "ethereum", FAKE_USDC, "USDC", "uniswap", null);

    store.setTokenRanks([{ chain: "ethereum", address: USDC, rank: 6, coingeckoId: "usd-coin", logoUrl: "https://cdn.test/cg-usdc.png" }]);

    expect(store.tokenLogos("ethereum", USDC)).toEqual([{ source: "coingecko", url: "https://cdn.test/cg-usdc.png" }]);
    expect(store.tokenLogos("ethereum", FAKE_USDC)).toEqual([]);
  });

  describe("sameAssetElsewhere", () => {
    it("matches a CoinGecko id, never a symbol", () => {
      seed(store, "ethereum", USDC, "USDC", "uniswap", null);
      seed(store, "bsc", USDC_BSC, "USDC", "pancakeswap", null);
      seed(store, "bsc", FAKE_USDC, "USDC", "pancakeswap", null);
      store.setTokenRanks([
        { chain: "ethereum", address: USDC, rank: 6, coingeckoId: "usd-coin" },
        { chain: "bsc", address: USDC_BSC, rank: 6, coingeckoId: "usd-coin" },
      ]);
      const token = (chain: ChainKey, address: string) => {
        const t = store.getToken(chain, address);
        if (!t) throw new Error("not seeded");
        return t;
      };

      expect(store.sameAssetElsewhere(token("ethereum", USDC))).toEqual([{ chain: "bsc", address: USDC_BSC }]);
      expect(store.sameAssetElsewhere(token("bsc", USDC_BSC))).toEqual([{ chain: "ethereum", address: USDC }]);
      expect(store.sameAssetElsewhere(token("bsc", FAKE_USDC))).toEqual([]);
    });

    it("matches a stock by issuer and underlying ticker, never across issuers", () => {
      seed(store, "ethereum", TSLAX_ETH, "TSLAx", "xstocks", null);
      seed(store, "solana", TSLAX_SOL, "TSLAx", "xstocks", null);
      seed(store, "bsc", "0x2222222222222222222222222222222222222222", "TSLAon", "ondo", null);
      const info = (provider: "xstocks" | "ondo", ticker: string) => ({
        provider,
        ticker,
        isin: null,
        halted: false,
        multiplier: null,
        referencePriceUsd: null,
        referenceAt: null,
      });
      store.setTokenStock("ethereum", TSLAX_ETH, info("xstocks", "TSLA"));
      store.setTokenStock("solana", TSLAX_SOL, info("xstocks", "TSLA"));
      store.setTokenStock("bsc", "0x2222222222222222222222222222222222222222", info("ondo", "TSLA"));
      const eth = store.getToken("ethereum", TSLAX_ETH);
      if (!eth) throw new Error("not seeded");

      expect(store.sameAssetElsewhere(eth)).toEqual([{ chain: "solana", address: TSLAX_SOL }]);
    });
  });
});

describe("migration v15", () => {
  it("keeps the logos a database already holds, each under the first source that listed the token", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-logos-"));
    try {
      const path = join(dir, "old.sqlite");
      const first = openDb(path);
      const old = new Store(first);
      seed(old, "solana", TSLAX_SOL, "TSLAx", "jupiter", "https://cdn.test/jupiter.png");
      seed(old, "solana", TSLAX_SOL, "TSLAx", "xstocks", null);
      seed(old, "ethereum", USDC, "USDC", "uniswap", "https://cdn.test/usdc.png");
      seed(old, "ethereum", FAKE_USDC, "USDC", "uniswap", null);
      first.exec("DROP INDEX credits_transferred; ALTER TABLE credits DROP COLUMN transferred_from"); // v20 (bridge_ops goes with v16 below)
      first.exec(
        "ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd; DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; DROP TABLE strategy_lanes; DROP INDEX credits_deposit; CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL; ALTER TABLE credits DROP COLUMN reserved_for_lane; DROP INDEX credits_converted; ALTER TABLE credits DROP COLUMN converted_from; ALTER TABLE asset_status DROP COLUMN detail; DROP TABLE bridge_ops; DROP TABLE token_logos; DROP INDEX tokens_coingecko; DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 14",
      );
      closeDb(first);

      const upgraded = openDb(path);
      const store = new Store(upgraded);
      expect(upgraded.prepare("PRAGMA user_version").get()).toEqual({ user_version: 35 });
      expect(store.tokenLogos("solana", TSLAX_SOL)).toEqual([{ source: "jupiter", url: "https://cdn.test/jupiter.png" }]);
      expect(store.tokenLogos("ethereum", USDC)).toEqual([{ source: "uniswap", url: "https://cdn.test/usdc.png" }]);
      expect(store.tokenLogos("ethereum", FAKE_USDC)).toEqual([]);
      closeDb(upgraded);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("logos through the catalog's syncs", () => {
  let store: Store;
  let catalog: TokenCatalog;

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    const chains = { enabled: (c: ChainKey) => c === "ethereum" || c === "solana", get: () => ({ isValidAddress: () => true }) } as unknown as ChainRegistry;
    catalog = new TokenCatalog(store, chains, new EventBus(store), { coingecko: { minIntervalMs: 0, retryDelayMs: 0, top: 250 } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a stock's issuer logo is kept next to the one Jupiter listed it with first", async () => {
    // As syncLists left it: Jupiter listed the mint, with its own icon.
    seed(store, "solana", TSLAX_SOL, "TSLAx", "jupiter", "https://cdn.test/jupiter.png");
    mockFetch((url) => {
      if (url.startsWith("https://api.xstocks.fi/api/v1/token")) {
        const node = {
          symbol: "TSLAx",
          name: "Tesla xStock",
          underlyingSymbol: "TSLA",
          underlyingIsin: "US88160R1014",
          isin: "CH1412858490",
          isTradingHalted: false,
          logo: "https://xstocks-metadata.backed.fi/logos/tokens/TSLAx.png",
          deployments: [{ address: `svm:${TSLAX_SOL}`, network: "Solana" }],
        };
        return json({ nodes: [node], page: { currentPage: 0, hasNextPage: false } });
      }
      if (url.includes("ondo-global-markets-token-list")) return json({ tokens: [] });
      return json([]); // Jupiter's verified list
    });

    await catalog.syncStocks();

    expect(bySource(store.tokenLogos("solana", TSLAX_SOL))).toEqual({
      jupiter: "https://cdn.test/jupiter.png",
      xstocks: "https://xstocks-metadata.backed.fi/logos/tokens/TSLAx.png",
    });
  });

  it("the market-cap sync records CoinGecko's image for the canonical contract", async () => {
    seed(store, "ethereum", USDC, "USDC", "uniswap", null);
    seed(store, "ethereum", FAKE_USDC, "USDC", "uniswap", null);
    const filler = Array.from({ length: 245 }, (_, i) => ({ id: `filler-${i}`, symbol: `f${i}`, name: `Filler ${i}`, market_cap_rank: 100 + i }));
    const markets = [
      { id: "usd-coin", symbol: "usdc", name: "USDC", image: "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png", market_cap_rank: 4 },
      ...filler,
    ];
    mockFetch((url) => (url.includes("/coins/markets") ? json(markets) : json([{ id: "usd-coin", platforms: { ethereum: USDC } }])));

    expect(await catalog.syncRanks()).toBe(1);

    expect(store.tokenLogos("ethereum", USDC)).toEqual([{ source: "coingecko", url: "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png" }]);
    expect(store.tokenLogos("ethereum", FAKE_USDC)).toEqual([]);
  });
});
