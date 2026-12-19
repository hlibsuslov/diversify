import { beforeEach, describe, expect, it } from "vitest";
import {
  CHAIN_STABLES,
  readableTokenName,
  stockCompany,
  companyTickersByTier,
  companyTier,
  MatchTier,
  WRAPPED_NATIVE,
  type ChainKey,
  type StockInfo,
  type TokenQuery,
} from "@diversify/shared";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";

describe("company names for stock tickers", () => {
  const tickers = (q: string) => [...companyTickersByTier(q).values()].flat().sort();

  it("finds a ticker by any word of its company's names", () => {
    expect(tickers("nvidia")).toEqual(["NVDA"]);
    expect(tickers("  Facebook ")).toEqual(["META"]);
    expect(tickers("google")).toEqual(["GOOG", "GOOGL"]);
    expect(tickers("McDonalds")).toEqual(["MCD"]);
    expect(tickers("s&p 500")).toEqual(["SPY"]);
    expect(tickers("eli lilly")).toEqual(["LLY"]);
    expect(tickers("micro")).toEqual(expect.arrayContaining(["AMD", "MSFT", "MSTR", "MU", "SMCI"]));
  });

  it("an exact name is as exact as a ticker; never a word in the middle of a name", () => {
    expect(companyTier("AAPL", "apple")).toBe(MatchTier.exact);
    expect(companyTier("AAPL", "app")).toBe(MatchTier.namePrefix);
    expect(companyTier("META", "platforms")).toBe(MatchTier.wordPrefix);
    expect(tickers("crosoft")).toEqual([]);
    expect(tickers("0x1234")).toEqual([]);
    expect(stockCompany("nvda")).toBe("NVIDIA");
    expect(stockCompany("ZZZZ")).toBeNull();
  });
});

describe("readable Binance-Peg names", () => {
  it("puts what the token is first and marks it as Binance's bridged copy", () => {
    expect(readableTokenName("ETH", "Binance-Peg Ethereum Token")).toBe("ETH (Binance-Peg)");
    expect(readableTokenName("USDT", "Binance-Peg BSC-USD")).toBe("USDT (Binance-Peg)");
    expect(readableTokenName("DOGE", "Binance-Pegged Dogecoin")).toBe("DOGE (Binance-Peg)");
    expect(readableTokenName("", "Binance-Peg XRP Token")).toBe("XRP Token (Binance-Peg)");
    expect(readableTokenName("CAKE", "PancakeSwap Token")).toBe("PancakeSwap Token");
    expect(readableTokenName("BPEG", "Not a Binance-Peg token")).toBe("Not a Binance-Peg token");
  });
});

describe("the chain's coin in a basket", () => {
  it("is the wrapped token the EVM chain config names, and has no entry on Solana", () => {
    for (const [chain, config] of Object.entries(EVM_CHAIN_CONFIG)) {
      expect(WRAPPED_NATIVE[chain as ChainKey]).toEqual({ address: config.wrappedNative.address.toLowerCase(), symbol: config.wrappedNative.symbol });
    }
    expect(WRAPPED_NATIVE.solana).toBeUndefined();
  });
});

describe("searching the catalog", () => {
  const BSC_USDT = CHAIN_STABLES.bsc.find((s) => s.symbol === "USDT")!.address;
  let store: Store;
  let seq: number;

  function add(t: { symbol: string; name?: string; chain?: ChainKey; liq?: number; rank?: number; tags?: string[]; stock?: Partial<StockInfo> }): string {
    const chain = t.chain ?? "bsc";
    const wrapped = WRAPPED_NATIVE[chain];
    const address = wrapped?.symbol === t.symbol ? wrapped.address : chain === "bsc" && t.symbol === "USDT" ? BSC_USDT : `0x${String(++seq).padStart(40, "0")}`;
    store.upsertTokenSeed({
      chain,
      address,
      symbol: t.symbol,
      name: t.name ?? t.symbol,
      decimals: 18,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: t.tags ?? [],
    });
    if (t.liq !== undefined) {
      store.setTokenMarket(chain, address, {
        priceUsd: 1,
        liquidityUsd: t.liq,
        volume24hUsd: null,
        fdvUsd: null,
        marketCapUsd: null,
        priceChange24hPct: null,
        pairCreatedAt: null,
        topPairUrl: null,
        updatedAt: new Date().toISOString(),
      });
    }
    if (t.rank !== undefined) store.db.prepare("UPDATE tokens SET mcap_rank = ? WHERE chain = ? AND address = ?").run(t.rank, chain, address);
    if (t.stock) {
      store.setTokenStock(chain, address, {
        provider: "xstocks",
        ticker: "NVDA",
        isin: null,
        halted: false,
        multiplier: null,
        referencePriceUsd: null,
        referenceAt: null,
        ...t.stock,
      });
    }
    return address;
  }

  const query = (over: Partial<TokenQuery>) => store.queryTokens({ chain: "bsc", sort: "rank", limit: 50, offset: 0, ...over });
  const symbols = (over: Partial<TokenQuery>) => query(over).items.map((t) => t.symbol);

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    seq = 0;
    add({ symbol: "NVDAx", name: "NVIDIA xStock", liq: 900_000, stock: { provider: "xstocks", ticker: "NVDA" } });
    add({ symbol: "NVDAon", name: "NVIDIA (Ondo Tokenized)", liq: 300_000, stock: { provider: "ondo", ticker: "NVDA" } });
    add({ symbol: "NVDAB", name: "NVIDIA (bStocks)", liq: 2_000_000, stock: { provider: "bstocks", ticker: "NVDA" } });
    add({ symbol: "TSLAx", name: "Tesla xStock", liq: 1_000_000, stock: { provider: "xstocks", ticker: "TSLA" } });
    add({ symbol: "TSLAon", name: "Tesla (Ondo Tokenized)", liq: 100_000, stock: { provider: "ondo", ticker: "TSLA" } });
    add({ symbol: "NVAI", name: "Nvidia AI Agent", liq: 5_000_000 });
    add({ symbol: "WBNB", name: "Wrapped BNB", liq: 50_000_000, rank: 25 });
    add({ symbol: "BNB", name: "BNB look-alike", liq: 90_000_000 });
    add({ symbol: "BNBX", name: "Stader BNBx", liq: 70_000_000, rank: 20 });
    add({ symbol: "ETH", name: "Binance-Peg Ethereum Token", liq: 80_000_000, rank: 30 });
    add({ symbol: "USDT", name: "Binance-Peg BSC-USD", liq: 100_000_000, rank: 3 });
    add({ symbol: "FUSD", name: "Fancy Dollar", tags: ["stablecoin"] });
    add({ symbol: "WETH", name: "Wrapped Ether", chain: "ethereum", rank: 30 });
  });

  it("finds a company's stocks from every issuer by its name, closest first and the issuers together", () => {
    // NVAI only shares the start of its name with the search.
    expect(symbols({ q: "nvidia", relevance: true, sort: "liquidity" })).toEqual(["NVDAB", "NVDAx", "NVDAon", "NVAI"]);
    expect(symbols({ q: "NVDA", relevance: true, sort: "liquidity" })).toEqual(["NVDAB", "NVDAx", "NVDAon"]);
  });

  it("keeps each stock's issuers together where the group's best row would be, and leaves the plain order alone without asking", () => {
    // By liquidity: NVDAB $2M, TSLAx $1M, NVDAx $0.9M, NVDAon $0.3M, TSLAon $0.1M.
    expect(symbols({ assetClass: "stock", sort: "liquidity" })).toEqual(["NVDAB", "TSLAx", "NVDAx", "NVDAon", "TSLAon"]);
    expect(symbols({ assetClass: "stock", sort: "liquidity", relevance: true })).toEqual(["NVDAB", "NVDAx", "NVDAon", "TSLAx", "TSLAon"]);
    expect(symbols({ assetClass: "stock", sort: "liquidity", dir: "asc", relevance: true })).toEqual(["TSLAon", "TSLAx", "NVDAon", "NVDAx", "NVDAB"]);
    expect(query({ assetClass: "stock", sort: "liquidity", relevance: true, limit: 2, offset: 2 }).items.map((t) => t.symbol)).toEqual(["NVDAon", "TSLAx"]);
  });

  it("puts the chain's coin first as its wrapped token, before an exact symbol and anything ranked higher", () => {
    expect(symbols({ q: "bnb", relevance: true })).toEqual(["WBNB", "BNB", "BNBX"]);
    expect(symbols({ q: "BNB", relevance: true, sort: "liquidity" })).toEqual(["WBNB", "BNB", "BNBX"]);
    // Ethereum's coin is ETH, so on BNB Chain "eth" is just a symbol: the Binance-Peg copy.
    expect(symbols({ q: "eth", relevance: true })).toEqual(["ETH"]);
    expect(store.queryTokens({ q: "eth", relevance: true, sort: "rank", limit: 10, offset: 0 }).items.map((t) => `${t.chain}:${t.symbol}`)).toEqual([
      "ethereum:WETH",
      "bsc:ETH",
    ]);
  });

  it("shows Binance-Peg names readably and still finds them by the name the list gave", () => {
    const [eth] = query({ q: "ethereum" }).items;
    expect(eth).toMatchObject({ symbol: "ETH", name: "ETH (Binance-Peg)" });
    expect(store.getToken("bsc", BSC_USDT)?.name).toBe("USDT (Binance-Peg)");
    expect(symbols({ q: "binance-peg" })).toEqual(["USDT", "ETH"]);
  });

  it("says how many matches the trusted filter hides, and lists exactly those on request", () => {
    // Trusted: ranked tokens and xStocks / Ondo stocks. The bStock, the look-alike BNB and NVAI are outside.
    const trusted = query({ q: "nvidia", trusted: true, relevance: true, sort: "liquidity" });
    expect(trusted.items.map((t) => t.symbol)).toEqual(["NVDAx", "NVDAon"]);
    expect(trusted.hidden).toBe(2);
    expect(symbols({ q: "nvidia", untrusted: true, relevance: true, sort: "liquidity" })).toEqual(["NVDAB", "NVAI"]);
    expect(query({ q: "bnb", trusted: true })).toMatchObject({ total: 2, hidden: 1 });
    // Only a search counts what it hides; a plain list or a list without the filter has nothing hidden.
    expect(query({ trusted: true })).not.toHaveProperty("hidden");
    expect(query({ q: "nvidia" })).not.toHaveProperty("hidden");
  });

  it("lists stablecoins: the engine's own and the ones a list tags", () => {
    expect(symbols({ stablecoin: true, sort: "symbol" })).toEqual(["FUSD", "USDT"]);
    expect(store.queryTokens({ chain: "ethereum", stablecoin: true, sort: "symbol", limit: 10, offset: 0 }).total).toBe(0);
  });
});
