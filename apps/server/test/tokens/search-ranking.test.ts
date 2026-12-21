import { beforeEach, describe, expect, it } from "vitest";
import {
  CHAIN_STABLES,
  orderTokens,
  searchMatches,
  AnalyticsQuery,
  TokenQuery,
  WRAPPED_NATIVE,
  type ChainKey,
  type StockInfo,
  type Token,
} from "@diversify/shared";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { representationsOf } from "../../src/engine/representations.ts";

/**
 * One table of searches, run against the server's SQL (Store.queryTokens) and the shared order the dev mock and Recent use
 * (orderTokens over searchMatches): both must give the expected order. docs/design/token-search.md.
 */
const usdc = (chain: ChainKey) => CHAIN_STABLES[chain].find((s) => s.symbol === "USDC")!.address;
const evm = (n: number) => `0x${String(n).padStart(40, "0")}`;

interface Seed {
  label: string;
  chain: ChainKey;
  address: string;
  symbol: string;
  name: string;
  verified?: boolean;
  liq?: number;
  rank?: number;
  cg?: string;
  stock?: Partial<StockInfo>;
}

const SEEDS: Seed[] = [
  { label: "WETH", chain: "ethereum", address: WRAPPED_NATIVE.ethereum!.address, symbol: "WETH", name: "Wrapped Ether", liq: 500e6, rank: 25, cg: "weth" },
  { label: "ETH.bsc", chain: "bsc", address: evm(1), symbol: "ETH", name: "Ether (bridged)", liq: 80e6, rank: 200, cg: "binance-peg-weth" },
  { label: "USDC.eth", chain: "ethereum", address: usdc("ethereum"), symbol: "USDC", name: "USD Coin", liq: 300e6, rank: 7, cg: "usd-coin" },
  { label: "USDC.bsc", chain: "bsc", address: usdc("bsc"), symbol: "USDC", name: "USD Coin", liq: 50e6, cg: "usd-coin" },
  { label: "USDC.sol", chain: "solana", address: usdc("solana"), symbol: "USDC", name: "USD Coin", liq: 90e6, cg: "usd-coin" },
  // Same symbol, more liquidity, nothing vouches for it.
  { label: "USDC.fake", chain: "ethereum", address: evm(2), symbol: "USDC", name: "USD Coin", verified: false, liq: 900e6 },
  // On a curated list, but not CoinGecko-matched.
  { label: "USDC.listed", chain: "bsc", address: evm(3), symbol: "USDC", name: "USDC Bridged", liq: 1e9 },
  { label: "LINK.eth", chain: "ethereum", address: evm(4), symbol: "LINK", name: "Chainlink", liq: 40e6, rank: 15, cg: "chainlink" },
  { label: "LINK.bsc", chain: "bsc", address: evm(5), symbol: "LINK", name: "ChainLink Token", liq: 90e6 },
  { label: "LINKA", chain: "ethereum", address: evm(6), symbol: "LINKA", name: "Link Ape", liq: 200e6 },
  { label: "BLINK", chain: "ethereum", address: evm(7), symbol: "BLINK", name: "Blink", liq: 300e6 },
  { label: "AAVE", chain: "ethereum", address: evm(8), symbol: "AAVE", name: "Aave", liq: 20e6, rank: 30, cg: "aave" },
  { label: "AAA", chain: "ethereum", address: evm(9), symbol: "AAA", name: "Triple A", verified: false, liq: 50e6 },
  {
    label: "NVDAx.eth",
    chain: "ethereum",
    address: evm(10),
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    liq: 900e3,
    stock: { provider: "xstocks", ticker: "NVDA" },
  },
  {
    label: "NVDAx.sol",
    chain: "solana",
    address: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    liq: 500e3,
    stock: { provider: "xstocks", ticker: "NVDA" },
  },
  {
    label: "NVDAon",
    chain: "ethereum",
    address: evm(11),
    symbol: "NVDAon",
    name: "NVIDIA (Ondo Tokenized)",
    liq: 300e3,
    stock: { provider: "ondo", ticker: "NVDA" },
  },
  { label: "NVDAB", chain: "bsc", address: evm(12), symbol: "NVDAB", name: "NVIDIA (bStocks)", liq: 2e6, stock: { provider: "bstocks", ticker: "NVDA" } },
  { label: "NVAI", chain: "bsc", address: evm(13), symbol: "NVAI", name: "Nvidia AI Agent", liq: 5e6 },
  {
    label: "AAPLx",
    chain: "solana",
    address: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
    symbol: "AAPLx",
    name: "Apple xStock",
    liq: 700e3,
    stock: { provider: "xstocks", ticker: "AAPL" },
  },
  {
    label: "AAPLon",
    chain: "ethereum",
    address: evm(14),
    symbol: "AAPLon",
    name: "Apple (Ondo Tokenized)",
    liq: 100e3,
    stock: { provider: "ondo", ticker: "AAPL" },
  },
  // A memecoin with the company's name as its symbol, deeper than the stocks: on a curated list, nothing more.
  { label: "APPLE.meme", chain: "bsc", address: evm(17), symbol: "APPLE", name: "Apple Meme", liq: 50e6 },
  { label: "PINE", chain: "bsc", address: evm(15), symbol: "PINE", name: "Pineapple", liq: 9e6 },
  {
    label: "XAUt",
    chain: "ethereum",
    address: "0x68749665ff8d2d112fa859aa293f07a622782f38",
    symbol: "XAUt",
    name: "Tether Gold",
    liq: 30e6,
    rank: 40,
    cg: "tether-gold",
  },
  {
    label: "PAXG",
    chain: "ethereum",
    address: "0x45804880de22913dafe09f4980848ece6ecbaf78",
    symbol: "PAXG",
    name: "PAX Gold",
    liq: 20e6,
    rank: 45,
    cg: "pax-gold",
  },
  { label: "GOLD.fake", chain: "ethereum", address: evm(16), symbol: "GOLD", name: "Gold Token", verified: false, liq: 100e6 },
];

const CASES: { q: string; expected: string[]; held?: string[] }[] = [
  // The chain's coin as its wrapped token, then the bridged copy with the same symbol; "Tether" only contains the text.
  { q: "eth", expected: ["WETH", "ETH.bsc", "XAUt"] },
  // One asset on three chains stays together; the listed copy after it; the unverified one is hidden.
  { q: "usdc", expected: ["USDC.eth", "USDC.sol", "USDC.bsc", "USDC.listed"] },
  // Already in the basket leads its tier, and its asset's other tokens follow it.
  { q: "usdc", held: [`bsc:${usdc("bsc")}`], expected: ["USDC.bsc", "USDC.eth", "USDC.sol", "USDC.listed"] },
  // Typed address finds even what search hides.
  { q: evm(2), expected: ["USDC.fake"] },
  { q: "link", expected: ["LINK.eth", "LINK.bsc", "LINKA", "BLINK"] },
  // Every issuer and chain of the share together (bStocks included), deepest first.
  { q: "nvda", expected: ["NVDAB", "NVDAx.eth", "NVDAx.sol", "NVDAon"] },
  { q: "nvidia", expected: ["NVDAB", "NVDAx.eth", "NVDAx.sol", "NVDAon", "NVAI"] },
  { q: "apple", expected: ["AAPLx", "AAPLon", "APPLE.meme", "PINE"] },
  // One letter: prefixes only, Apple's market cap before Aave's rank, the listed memecoin after them; then word prefixes by liquidity.
  { q: "a", expected: ["AAPLx", "AAPLon", "AAVE", "APPLE.meme", "LINKA", "NVAI"] },
  // Gold tokens by their names; the look-alike with the exact symbol stays hidden.
  { q: "gold", expected: ["XAUt", "PAXG"] },
];

describe("search ranking: server SQL and the shared order agree", () => {
  let store: Store;
  const labelOf = new Map<string, string>();
  const label = (t: Pick<Token, "chain" | "address">) => labelOf.get(`${t.chain}:${t.address.toLowerCase()}`) ?? `${t.chain}:${t.address}`;

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    for (const s of SEEDS) {
      const address = s.chain === "solana" ? s.address : s.address.toLowerCase();
      labelOf.set(`${s.chain}:${address.toLowerCase()}`, s.label);
      store.upsertTokenSeed({
        chain: s.chain,
        address,
        symbol: s.symbol,
        name: s.name,
        decimals: 18,
        logoUrl: null,
        source: "test",
        verified: s.verified ?? true,
        tags: [],
      });
      if (s.liq !== undefined) {
        store.setTokenMarket(s.chain, address, {
          priceUsd: 1,
          liquidityUsd: s.liq,
          volume24hUsd: null,
          fdvUsd: null,
          marketCapUsd: null,
          priceChange24hPct: null,
          pairCreatedAt: null,
          topPairUrl: null,
          updatedAt: new Date().toISOString(),
        });
      }
      store.db.prepare("UPDATE tokens SET mcap_rank = ?, coingecko_id = ? WHERE chain = ? AND address = ?").run(s.rank ?? null, s.cg ?? null, s.chain, address);
      if (s.stock) {
        store.setTokenStock(s.chain, address, {
          provider: "xstocks",
          ticker: "NVDA",
          isin: null,
          halted: false,
          multiplier: null,
          referencePriceUsd: null,
          referenceAt: null,
          ...s.stock,
        });
      }
    }
  });

  for (const c of CASES) {
    it(`"${c.q}"${c.held ? " with a held token" : ""}`, () => {
      const server = store.queryTokens(TokenQuery.parse({ q: c.q, limit: 100, ...(c.held && { held: c.held.join(",") }) }));
      expect(server.items.map(label)).toEqual(c.expected);
      expect(server.total).toBe(c.expected.length);
      const all = store.queryTokens(TokenQuery.parse({ limit: 500 })).items;
      expect(orderTokens(searchMatches(all, c.q), { q: c.q, ...(c.held && { held: c.held }) }).map(label)).toEqual(c.expected);
    });
  }

  it("lists unverified matches on request, after everything vouched for", () => {
    const server = store.queryTokens(TokenQuery.parse({ q: "usdc", unverified: true, limit: 100 }));
    expect(server.items.map(label)).toEqual(["USDC.eth", "USDC.sol", "USDC.bsc", "USDC.listed", "USDC.fake"]);
    // Even an exact symbol: a look-alike never outranks a weaker match that something vouches for.
    const gold = store.queryTokens(TokenQuery.parse({ q: "gold", unverified: true, limit: 100 }));
    expect(gold.items.map(label)).toEqual(["XAUt", "PAXG", "GOLD.fake"]);
    const all = store.queryTokens(TokenQuery.parse({ limit: 500 })).items;
    expect(orderTokens(searchMatches(all, "gold", { unverified: true }), { q: "gold" }).map(label)).toEqual(["XAUt", "PAXG", "GOLD.fake"]);
  });

  it("finds a token by its address typed in any case", () => {
    expect(store.queryTokens(TokenQuery.parse({ q: evm(2).replace("0x", "0X"), limit: 100 })).items.map(label)).toEqual(["USDC.fake"]);
  });

  it("keeps testnets out on the server when asked for mainnets only", () => {
    store.upsertTokenSeed({
      chain: "sepolia",
      address: evm(99),
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    expect(store.queryTokens(TokenQuery.parse({ q: "usdc", limit: 100 })).total).toBe(5);
    expect(store.queryTokens(TokenQuery.parse({ q: "usdc", mainnet: true, limit: 100 })).total).toBe(4);
  });

  it('reads the query-string flag "false" as false', () => {
    expect(TokenQuery.parse({ verified: "false", trusted: "0", relevance: "true" })).toMatchObject({ verified: false, trusted: false, relevance: true });
    expect(TokenQuery.parse({ verified: "False" }).verified).toBe(false);
    expect(AnalyticsQuery.parse({ includePaper: "false" }).includePaper).toBe(false);
    expect(AnalyticsQuery.parse({}).includePaper).toBe(true);
    // A basket's tokens with their fallbacks: 20 rows of up to 6 tokens each.
    expect(TokenQuery.parse({ held: Array.from({ length: 120 }, (_, i) => `bsc:${evm(i)}`).join(",") }).held).toHaveLength(120);
  });

  it("exposes the CoinGecko id", () => {
    expect(store.getToken("ethereum", usdc("ethereum"))?.coingeckoId).toBe("usd-coin");
  });

  it("finds a share's tokens by its company, never a long search that is only inside another stock's name", () => {
    // A stock whose name merely contains the search: kept by the old rule once the search was 7+ characters long.
    store.upsertTokenSeed({
      chain: "ethereum",
      address: evm(50),
      symbol: "PNAPx",
      name: "Pineapple Holdings xStock",
      decimals: 18,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    store.setTokenStock("ethereum", evm(50), {
      provider: "xstocks",
      ticker: "PNAP",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: null,
      referenceAt: null,
    });
    expect(representationsOf(store, "apple").map((g) => g.underlying)).toEqual(["AAPL"]);
    expect(representationsOf(store, "pineapple").map((g) => g.underlying)).toEqual(["PNAP"]);
    expect(representationsOf(store, "eapple holdings").map((g) => g.underlying)).toEqual([]);
    expect(representationsOf(store, "nvidia")[0]?.representations.map((r) => r.symbol)).toEqual(["NVDAB", "NVDAx", "NVDAx", "NVDAon"]);
  });
});
