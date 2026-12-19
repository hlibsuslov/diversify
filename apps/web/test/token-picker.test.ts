/**
 * The basket's token picker dialog (issue #28): what each quick section asks the catalog, the chain's coin shown first
 * and added as its wrapped token, a stock's issuers under one heading, the selection and Recent.
 */
import { CHAINS, WRAPPED_NATIVE, type ChainKey, type KeyValueStorage, type StockInfo, type Token } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  buildEntries,
  groupByKind,
  MAX_RECENT,
  matchesText,
  nativeMatch,
  optionsOf,
  pickerGroups,
  readRecent,
  rememberRecent,
  sectionQuery,
  toggleSelection,
  tokenIssuer,
  tokenRefKey,
  tokenKind,
} from "../src/components/common/token-picker-model.ts";
import { sharesPerToken, stockPremiumPct } from "../src/lib/stocks.ts";

const WBNB = WRAPPED_NATIVE.bsc!.address;

function token(symbol: string, over: Omit<Partial<Token>, "stock"> & { stock?: Partial<StockInfo> | null } = {}): Token {
  const { stock, ...rest } = over;
  return {
    chain: "bsc",
    address: symbol === "WBNB" ? WBNB : `0x${Buffer.from(symbol.padEnd(20, "_")).toString("hex").slice(0, 40)}`,
    symbol,
    name: symbol,
    decimals: 18,
    logoUrl: null,
    assetClass: stock ? "stock" : "crypto",
    stock: stock
      ? { provider: "xstocks", ticker: "NVDA", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null, ...stock }
      : null,
    sources: [],
    verified: true,
    favorite: false,
    tags: [],
    market: null,
    risk: null,
    rank: null,
    updatedAt: "2026-12-11T00:00:00.000Z",
    ...rest,
  };
}

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

describe("the quick sections", () => {
  const base = { chain: "bsc" as ChainKey, q: "", sort: "rank" as const, trusted: true, ranked: true, limit: 50 };

  it("ask the catalog for the picker order, and Top 1000 only where the catalog draws up the list", () => {
    expect(sectionQuery("all", { ...base, q: "nvidia" })).toEqual({ chain: "bsc", q: "nvidia", trusted: true, relevance: true, sort: "rank", limit: 50 });
    expect(sectionQuery("popular", base)).toMatchObject({ assetClass: "crypto", trusted: true, sort: "rank" });
    expect(sectionQuery("stablecoins", base)).toMatchObject({ stablecoin: true, trusted: true });
    // The owner's own lists are never filtered by rank.
    expect(sectionQuery("favorites", base)).not.toHaveProperty("trusted");
    expect(sectionQuery("favorites", base)).toMatchObject({ favorite: true });
    expect(sectionQuery("recent", base)).toBeNull();
    expect(sectionQuery("all", { ...base, trusted: false })).not.toHaveProperty("trusted");
  });

  it("rank a search's tokens already in the basket first within their tier, and only a search", () => {
    const held = ["bsc:0xabc"];
    expect(sectionQuery("all", { ...base, q: "usdc", held })).toMatchObject({ held });
    expect(sectionQuery("all", { ...base, held })).not.toHaveProperty("held");
    expect(sectionQuery("all", { ...base, q: "usdc", held: [] })).not.toHaveProperty("held");
  });

  it("sort stocks by their company's market-cap rank, and test networks by liquidity, which have no rank", () => {
    expect(sectionQuery("stocks", base)).toMatchObject({ assetClass: "stock", sort: "rank" });
    expect(sectionQuery("stocks", { ...base, sort: "symbol" })).toMatchObject({ sort: "symbol" });
    const testnet = { ...base, chain: "bsc-testnet" as ChainKey, ranked: false };
    expect(sectionQuery("all", testnet)).toEqual({ chain: "bsc-testnet", relevance: true, sort: "liquidity", limit: 50 });
    // Popular on a test network: the tokens a list vouches for.
    expect(sectionQuery("popular", testnet)).toMatchObject({ assetClass: "crypto", verified: true });
  });
});

describe("the chain's coin", () => {
  it("matches when the search spells it, on EVM chains, as the wrapped token", () => {
    expect(nativeMatch("bsc", "bnb")).toEqual({ address: WBNB, symbol: "WBNB", coin: "BNB" });
    expect(nativeMatch("bsc", " Bn ")).toMatchObject({ coin: "BNB" });
    expect(nativeMatch("ethereum", "eth")).toMatchObject({ symbol: "WETH", coin: "ETH" });
    expect(nativeMatch("bsc", "wbnb")).toBeNull();
    expect(nativeMatch("bsc", "")).toBeNull();
    // SOL can't be held as wSOL: the engine's swaps unwrap it.
    expect(nativeMatch("solana", "sol")).toBeNull();
    expect(CHAINS.solana.nativeSymbol).toBe("SOL");
  });

  it("comes first, in place of its wrapped token, which is not listed twice", () => {
    const items = [token("BNBX"), token("WBNB", { rank: 25 }), token("CAKE")];
    const entries = buildEntries(items, { native: nativeMatch("bsc", "bnb") });
    expect(entries.map((e) => e.kind)).toEqual(["native", "token", "token"]);
    expect(entries[0]).toMatchObject({ native: { coin: "BNB" }, token: { symbol: "WBNB", rank: 25 } });
    expect(optionsOf(entries)).toEqual([
      { key: `native:${WBNB}`, address: WBNB, symbol: "BNB" },
      { key: items[0]!.address, address: items[0]!.address, symbol: "BNBX" },
      { key: items[2]!.address, address: items[2]!.address, symbol: "CAKE" },
    ]);
    // Not loaded yet: still first, with what the picker knows of it.
    expect(buildEntries([token("CAKE")], { native: nativeMatch("bsc", "bnb") })[0]).toMatchObject({ kind: "native", token: null });
  });
});

describe("a stock's issuers", () => {
  const nvdab = token("NVDAB", { stock: { provider: "bstocks", ticker: "NVDA" } });
  const nvdaon = token("NVDAon", { stock: { provider: "ondo", ticker: "nvda" } });
  const nvdax = token("NVDAx", { stock: { provider: "xstocks", ticker: "NVDA" } });
  const tslax = token("TSLAx", { stock: { provider: "xstocks", ticker: "TSLA" } });

  it("are listed under one heading with the company's name, where the first of them is", () => {
    const entries = buildEntries([nvdab, tslax, token("NVAI"), nvdaon, nvdax]);
    expect(entries.map((e) => e.kind)).toEqual(["stock", "token", "token"]);
    expect(entries[0]).toMatchObject({ ticker: "NVDA", company: "NVIDIA", tokens: [nvdab, nvdaon, nvdax] });
    // A stock from one issuer is a plain row, and the keyboard walks the rows in the order shown.
    expect(entries[1]).toMatchObject({ kind: "token", token: tslax });
    expect(optionsOf(entries).map((o) => o.symbol)).toEqual(["NVDAB", "NVDAon", "NVDAx", "TSLAx", "NVAI"]);
  });

  it("keep each token once, and leave out what another list already shows", () => {
    expect(optionsOf(buildEntries([nvdax, nvdax, nvdaon])).map((o) => o.symbol)).toEqual(["NVDAx", "NVDAon"]);
    expect(optionsOf(buildEntries([nvdab, nvdax], { exclude: new Set([nvdax.address]) })).map((o) => o.symbol)).toEqual(["NVDAB"]);
  });

  it("show the premium per share, counting a bStock as min(1, multiplier) shares like the engine", () => {
    const market = {
      priceUsd: 25,
      liquidityUsd: 1,
      volume24hUsd: null,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: "",
    };
    const bstock = token("SNXXB", { market, stock: { provider: "bstocks", ticker: "SNXX", multiplier: 0.125, referencePriceUsd: 200 } });
    expect(sharesPerToken(bstock)).toBe(0.125);
    expect(stockPremiumPct(bstock)).toBeCloseTo(0, 6);
    expect(stockPremiumPct({ ...bstock, stock: { ...bstock.stock!, multiplier: null } })).toBeNull();
    expect(stockPremiumPct({ ...bstock, stock: { ...bstock.stock!, multiplier: 1.002 } })).toBeCloseTo(-87.5, 6);
    const ondo = token("SNXXon", { market, stock: { provider: "ondo", ticker: "SNXX", multiplier: 3, referencePriceUsd: 20 } });
    expect(stockPremiumPct(ondo)).toBeCloseTo(25, 6);
    expect(sharesPerToken({ chain: "solana", stock: { ...ondo.stock!, provider: "xstocks", multiplier: 1.05 } })).toBe(1.05);
  });
});

describe("the all-network catalog", () => {
  it("keeps the same contract address on different networks and deduplicates within a network", () => {
    const bsc = token("USD");
    const ethereum = { ...bsc, chain: "ethereum" as const };
    const entries = buildEntries([bsc, ethereum, bsc], { acrossChains: true });
    expect(optionsOf(entries, true).map((o) => [o.chain, o.address])).toEqual([
      ["bsc", bsc.address],
      ["ethereum", ethereum.address],
    ]);
    expect(optionsOf(buildEntries([bsc, ethereum], { acrossChains: true, exclude: new Set([tokenRefKey(bsc)]) }), true)).toMatchObject([
      { chain: "ethereum", address: ethereum.address },
    ]);
  });
});

describe("picking", () => {
  const ref = (address: string, chain: ChainKey = "bsc") => ({ chain, address });
  const opts = { taken: new Set([tokenRefKey(ref("0xaaaa"))]), room: 2 };

  it("adds and removes, in the order picked, ignoring case on EVM", () => {
    let s = toggleSelection([], ref("0xBBBB"), opts);
    s = toggleSelection(s, ref("0xcccc"), opts);
    expect(s).toEqual([ref("0xBBBB"), ref("0xcccc")]);
    expect(toggleSelection(s, ref("0xbbbb"), opts)).toEqual([ref("0xcccc")]);
  });

  it("never picks a token already in the basket, nor more than the basket has room for", () => {
    expect(toggleSelection([], ref("0xAAAA"), opts)).toEqual([]);
    expect(toggleSelection([ref("0xbbbb"), ref("0xcccc")], ref("0xdddd"), opts)).toEqual([ref("0xbbbb"), ref("0xcccc")]);
    // The same contract address on another chain is a different token.
    expect(toggleSelection([], ref("0xAAAA", "ethereum"), opts)).toEqual([ref("0xAAAA", "ethereum")]);
    expect(toggleSelection([ref("0xBBBB")], ref("0xbbbb", "ethereum"), opts)).toEqual([ref("0xBBBB"), ref("0xbbbb", "ethereum")]);
  });

  it("tells Solana mints apart by case", () => {
    const sol = { taken: new Set<string>(), room: 5 };
    expect(toggleSelection([ref("MintA", "solana")], ref("minta", "solana"), sol)).toEqual([ref("MintA", "solana"), ref("minta", "solana")]);
  });

  it("searches Recent the way the catalog does: symbol, name, word starts, whole address", () => {
    const cake = token("CAKE", { name: "PancakeSwap Token" });
    expect(matchesText(cake, "pancake")).toBe(true);
    expect(matchesText(cake, "tok")).toBe(true);
    expect(matchesText(cake, cake.address.toUpperCase())).toBe(true);
    // Part of an address is not a match on the server either.
    expect(matchesText(cake, cake.address.slice(0, 10))).toBe(false);
    expect(matchesText(cake, "uni")).toBe(false);
    // Substrings only from three characters.
    expect(matchesText(cake, "ak")).toBe(false);
    expect(matchesText(cake, " ")).toBe(true);
  });
});

describe("Recent", () => {
  it("keeps the tokens added from this browser per network, newest first, each once", () => {
    const storage = memoryStorage();
    rememberRecent(storage, "bsc", ["0xa", "0xb"]);
    rememberRecent(storage, "bsc", ["0xA", "0xc"]);
    rememberRecent(storage, "ethereum", ["0xe"]);
    expect(readRecent(storage, "bsc")).toEqual(["0xc", "0xA", "0xb"]);
    expect(readRecent(storage, "ethereum")).toEqual(["0xe"]);
    expect(readRecent(storage, "solana")).toEqual([]);
  });

  it("keeps the newest MAX_RECENT, and starts over from damaged text", () => {
    const storage = memoryStorage();
    rememberRecent(
      storage,
      "bsc",
      Array.from({ length: MAX_RECENT + 3 }, (_, i) => `0x${i}`),
    );
    expect(readRecent(storage, "bsc")).toHaveLength(MAX_RECENT);
    expect(readRecent(storage, "bsc")[0]).toBe(`0x${MAX_RECENT + 2}`);
    storage.data.set("diversify-recent-tokens", "{not json");
    expect(readRecent(storage, "bsc")).toEqual([]);
    storage.data.set("diversify-recent-tokens", JSON.stringify({ bsc: [1, "0xok"] }));
    expect(readRecent(storage, "bsc")).toEqual(["0xok"]);
  });
});

describe("kinds (issue #65)", () => {
  const usdt = token("USDT", { address: "0x55d398326f99059ff775485246999027b3197955" });
  const tagged = token("FDUSD", { tags: ["stablecoin"] });
  const cake = token("CAKE");
  const nvda = token("NVDAx", { stock: { ticker: "NVDA" } });
  const spy = token("SPYx", { stock: { ticker: "SPY" } });
  const gold = token("XAUt0", { address: "0x21caef8a43163eea865baee23b9c2e327696a3bf" });

  it("tell crypto, stablecoins, stocks, ETFs and metals apart", () => {
    expect([cake, usdt, tagged, nvda, spy, gold].map(tokenKind)).toEqual(["crypto", "stablecoin", "stablecoin", "stock", "etf", "commodity"]);
  });

  it("group the list in a fixed order, the chain's coin with crypto, and keep the order within a kind", () => {
    const shiba = token("SHIB");
    const entries = buildEntries([usdt, nvda, cake, gold, shiba, spy], { native: nativeMatch("bsc", "bnb") });
    const groups = groupByKind(entries);
    expect(groups.map((g) => g.kind)).toEqual(["crypto", "stablecoin", "stock", "etf", "commodity"]);
    expect(groups[0]!.entries.map((e) => e.kind)).toEqual(["native", "token", "token"]);
    expect(groups[0]!.entries.slice(1).map((e) => (e.kind === "token" ? e.token.symbol : ""))).toEqual(["CAKE", "SHIB"]);
  });

  it("leave out kinds with nothing in them", () => {
    expect(groupByKind(buildEntries([nvda])).map((g) => g.kind)).toEqual(["stock"]);
    expect(groupByKind([])).toEqual([]);
  });
});

describe("issuers (issue #65)", () => {
  it("name a stock's issuer and a metal's, by its published address only", () => {
    expect(tokenIssuer(token("NVDAon", { stock: { provider: "ondo" } }))).toBe("ondo");
    expect(tokenIssuer(token("XAUt0", { address: "0x21caef8a43163eea865baee23b9c2e327696a3bf" }))).toBe("tether");
    expect(tokenIssuer(token("XAUt0"))).toBeNull();
    expect(tokenIssuer(token("CAKE"))).toBeNull();
  });
});

describe("when the list is grouped by kind (issue #65 review)", () => {
  const usdt = token("USDT", { address: "0x55d398326f99059ff775485246999027b3197955" });
  const usdtPeg = token("USDTX");
  it("groups everything at once only without a search: a search keeps the closest match first", () => {
    const entries = buildEntries([usdt, usdtPeg]);
    expect(pickerGroups(entries, { section: "all", q: "" }).map((g) => g.kind)).toEqual(["crypto", "stablecoin"]);
    const searched = pickerGroups(entries, { section: "all", q: "usdt" });
    expect(searched).toEqual([{ kind: null, entries }]);
    expect(pickerGroups(entries, { section: "stocks", q: "" })).toEqual([{ kind: null, entries }]);
  });
});
