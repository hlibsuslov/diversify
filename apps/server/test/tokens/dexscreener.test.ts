import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchMarketData, poolDepth, searchTokens } from "../../src/tokens/providers/dexscreener.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const PEPE = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const WRAPPED: Record<string, string> = {
  ethereum: WETH,
  bsc: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  solana: "So11111111111111111111111111111111111111112",
};
const CAKE = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";
const FAST = { minIntervalMs: 0 };

interface PairInit {
  chainId?: string;
  base: string;
  quote?: string;
  liquidityUsd?: number | null;
  volume24h?: number | null;
  priceUsd?: string | null;
  url?: string;
  symbol?: string;
  name?: string;
  imageUrl?: string;
}

function pair(init: PairInit) {
  return {
    chainId: init.chainId ?? "ethereum",
    dexId: "uniswap",
    url: init.url ?? `https://dexscreener.com/${init.chainId ?? "ethereum"}/${init.base}`,
    pairAddress: `pair:${init.url ?? ""}:${init.base}:${init.liquidityUsd}`,
    baseToken: { address: init.base, name: init.name ?? "Token", symbol: init.symbol ?? "TKN" },
    quoteToken: { address: init.quote ?? WRAPPED[init.chainId ?? "ethereum"], name: "Wrapped Ether", symbol: "WETH" },
    priceUsd: init.priceUsd === undefined ? "1.5" : init.priceUsd,
    priceChange: { h24: -3.41 },
    volume: { h24: init.volume24h === undefined ? 1000 : init.volume24h },
    liquidity: init.liquidityUsd === null ? undefined : { usd: init.liquidityUsd ?? 5000 },
    fdv: 1_500_000,
    marketCap: 1_400_000,
    pairCreatedAt: 1681492871000,
    info: init.imageUrl ? { imageUrl: init.imageUrl } : undefined,
  };
}

describe("fetchMarketData", () => {
  it("picks the deepest-liquidity pair where the token is the base and fills the market fields", async () => {
    const fetchMock = mockFetch(() =>
      json([
        pair({ base: PEPE, liquidityUsd: 10_000, priceUsd: "0.000001", url: "https://dexscreener.com/ethereum/shallow" }),
        pair({ base: PEPE, liquidityUsd: 22_307_709.37, priceUsd: "0.000003638", volume24h: 1_337_906.16, url: "https://dexscreener.com/ethereum/deep" }),
        // PEPE is only the quote here: even with the most liquidity it must be ignored.
        pair({ base: WETH, quote: PEPE, liquidityUsd: 900_000_000, priceUsd: "3000" }),
      ]),
    );
    const { errors, onError } = errorCollector();
    const market = await fetchMarketData("ethereum", [PEPE], { ...FAST, onError });

    expect(requestedUrls(fetchMock)).toEqual([`https://api.dexscreener.com/tokens/v1/ethereum/${PEPE.toLowerCase()}`]);
    expect(errors).toEqual([]);
    expect([...market.keys()]).toEqual([PEPE.toLowerCase()]);
    expect(market.get(PEPE.toLowerCase())).toMatchObject({
      priceUsd: 0.000003638,
      liquidityUsd: 22_307_709.37,
      volume24hUsd: 1_337_906.16,
      fdvUsd: 1_500_000,
      marketCapUsd: 1_400_000,
      priceChange24hPct: -3.41,
      pairCreatedAt: "2023-04-14T17:21:11.000Z",
      topPairUrl: "https://dexscreener.com/ethereum/deep",
    });
    expect(Number.isNaN(Date.parse(market.get(PEPE.toLowerCase())!.updatedAt))).toBe(false);
  });

  it("breaks liquidity ties by 24h volume and ranks pairs without liquidity last", async () => {
    mockFetch(() =>
      json([
        pair({ base: PEPE, liquidityUsd: null, volume24h: 9_999_999, url: "https://dexscreener.com/ethereum/no-liq" }),
        pair({ base: PEPE, liquidityUsd: 10_000, volume24h: 10, url: "https://dexscreener.com/ethereum/low-vol" }),
        pair({ base: PEPE, liquidityUsd: 10_000, volume24h: 500, url: "https://dexscreener.com/ethereum/high-vol" }),
      ]),
    );
    const market = await fetchMarketData("ethereum", [PEPE], FAST);
    expect(market.get(PEPE.toLowerCase())?.topPairUrl).toBe("https://dexscreener.com/ethereum/high-vol");
  });

  it("keeps Solana addresses case-sensitive and turns missing numbers into null", async () => {
    const SOL = "So11111111111111111111111111111111111111112";
    const fetchMock = mockFetch(() => json([pair({ chainId: "solana", base: SOL, liquidityUsd: null, priceUsd: null, volume24h: null })]));
    const market = await fetchMarketData("solana", [SOL], FAST);

    expect(requestedUrls(fetchMock)[0]).toBe(`https://api.dexscreener.com/tokens/v1/solana/${SOL}`);
    expect(market.get(SOL)).toMatchObject({ priceUsd: null, liquidityUsd: null, volume24hUsd: null });
  });

  it("requests batches of 30 one after another and merges the results", async () => {
    const addresses = Array.from({ length: 65 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = mockFetch(async (url) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      const batch = url.split("/").pop()!.split(",");
      return json(batch.map((base) => pair({ chainId: "bsc", base })));
    });

    const market = await fetchMarketData("bsc", addresses, FAST);

    const sizes = requestedUrls(fetchMock).map((u) => u.split("/").pop()!.split(",").length);
    expect(sizes).toEqual([30, 30, 5]);
    expect(maxInFlight).toBe(1);
    expect(market.size).toBe(65);
  });

  it("deduplicates addresses and never sends invalid ones", async () => {
    const fetchMock = mockFetch(() => json([]));
    await fetchMarketData("ethereum", [PEPE, PEPE.toLowerCase(), "native", "0x123", "../../etc/passwd", "0xZZ82508145454Ce325dDbE47a25d4ec3d2311933"], FAST);
    expect(requestedUrls(fetchMock)).toEqual([`https://api.dexscreener.com/tokens/v1/ethereum/${PEPE.toLowerCase()}`]);

    fetchMock.mockClear();
    expect((await fetchMarketData("ethereum", ["native", "junk"], FAST)).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ignores pairs of another chain or for tokens that were not requested", async () => {
    mockFetch(() => json([pair({ chainId: "bsc", base: PEPE }), pair({ base: CAKE }), { garbage: true }]));
    const market = await fetchMarketData("ethereum", [PEPE], FAST);
    expect(market.size).toBe(0);
  });

  it("returns an empty map without a request for chains DexScreener does not cover", async () => {
    const fetchMock = mockFetch(() => json([]));
    expect((await fetchMarketData("sepolia", [PEPE], FAST)).size).toBe(0);
    expect((await fetchMarketData("mock", [PEPE], FAST)).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops after a 429 and keeps what it already has", async () => {
    const addresses = Array.from({ length: 70 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    let call = 0;
    const fetchMock = mockFetch((url) => {
      call++;
      if (call === 2) return json({ message: "slow down" }, 429);
      return json(
        url
          .split("/")
          .pop()!
          .split(",")
          .map((base) => pair({ base })),
      );
    });
    const { errors, onError } = errorCollector();
    const market = await fetchMarketData("ethereum", addresses, { ...FAST, onError });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(market.size).toBe(30);
    expect(errors).toEqual(["dexscreener: HTTP 429"]);
  });

  it("continues with the next batch after another HTTP error", async () => {
    const addresses = Array.from({ length: 31 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    let call = 0;
    mockFetch((url) =>
      ++call === 1
        ? json({}, 500)
        : json(
            url
              .split("/")
              .pop()!
              .split(",")
              .map((base) => pair({ base })),
          ),
    );
    const { errors, onError } = errorCollector();
    const market = await fetchMarketData("ethereum", addresses, { ...FAST, onError });
    expect(market.size).toBe(1);
    expect(errors).toEqual(["dexscreener: HTTP 500"]);
  });

  it("does not throw on network failure or malformed bodies", async () => {
    const { errors, onError } = errorCollector();
    mockFetch(() => {
      throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
    });
    expect((await fetchMarketData("ethereum", [PEPE], { ...FAST, onError })).size).toBe(0);
    mockFetch(() => json({ not: "an array" }));
    expect((await fetchMarketData("ethereum", [PEPE], { ...FAST, onError })).size).toBe(0);
    expect(errors[0]).toBe("dexscreener: fetch failed: ECONNRESET");
    expect(errors[1]).toMatch(/^dexscreener: unexpected response/);
  });
});

describe("searchTokens", () => {
  const response = {
    schemaVersion: "1.0.0",
    pairs: [
      pair({ base: PEPE, symbol: "PEPE", name: "Pepe", liquidityUsd: 22_000_000, imageUrl: "https://cdn.dexscreener.com/pepe.png" }),
      pair({ base: PEPE, symbol: "PEPE", name: "Pepe", liquidityUsd: 1_000 }),
      pair({ chainId: "bsc", base: "0x25d887Ce7a35172C62FeBFD67a1856F20FaEbB00", symbol: "PEPE", name: "Pepe BSC", liquidityUsd: 3_000_000 }),
      pair({ chainId: "solana", base: "BzPEPE1111111111111111111111111111111111111", symbol: "PEPE", name: "Pepe SOL", liquidityUsd: 40_000 }),
      pair({ chainId: "base", base: "0x8888888888888888888888888888888888888888", symbol: "PEPE", name: "Unsupported chain", liquidityUsd: 99_000_000 }),
      pair({ base: CAKE, symbol: "\u202E", name: "Invisible symbol", liquidityUsd: 5_000_000 }),
    ],
  };

  it("groups pairs per token, keeps supported chains and sorts by liquidity", async () => {
    const fetchMock = mockFetch(() => json(response));
    const found = await searchTokens("  pepe ", FAST);

    expect(requestedUrls(fetchMock)).toEqual(["https://api.dexscreener.com/latest/dex/search?q=pepe"]);
    expect(found.map((t) => [t.chain, t.name, t.market.liquidityUsd])).toEqual([
      ["ethereum", "Pepe", 22_000_000],
      ["bsc", "Pepe BSC", 3_000_000],
      ["solana", "Pepe SOL", 40_000],
    ]);
    expect(found[0]).toMatchObject({
      address: PEPE.toLowerCase(),
      symbol: "PEPE",
      decimals: null,
      logoUrl: "https://cdn.dexscreener.com/pepe.png",
      source: "dexscreener",
      verified: false,
      tags: [],
    });
    expect(found[1]?.address).toBe("0x25d887ce7a35172c62febfd67a1856f20faebb00");
  });

  it("filters by chain, honours the limit and encodes the query", async () => {
    const fetchMock = mockFetch(() => json(response));
    expect((await searchTokens("pepe", { ...FAST, chain: "bsc" })).map((t) => t.chain)).toEqual(["bsc"]);
    expect(await searchTokens("pepe", { ...FAST, limit: 2 })).toHaveLength(2);
    await searchTokens("a&b=c d", FAST);
    expect(requestedUrls(fetchMock).at(-1)).toBe("https://api.dexscreener.com/latest/dex/search?q=a%26b%3Dc%20d");
  });

  it("returns [] for too-short queries without a request, and for failures with an error", async () => {
    const fetchMock = mockFetch(() => json({ schemaVersion: "1.0.0", pairs: null }));
    expect(await searchTokens(" a ", FAST)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await searchTokens("zzzz", FAST)).toEqual([]);

    mockFetch(() => json({}, 500));
    const { errors, onError } = errorCollector();
    expect(await searchTokens("pepe", { ...FAST, onError })).toEqual([]);
    expect(errors).toEqual(["dexscreener: HTTP 500"]);
  });
});

// The token's own pool list (token-pairs endpoint): the shape and the values of a recorded answer for XAUt on Ethereum,
// 2026-12-17, trimmed to one pool per quote coin that matters here.
describe("pools against stablecoins and majors", () => {
  const XAUT = "0x68749665FF8D2d112Fa859AA293F07A622782F38";
  const QUOTES = {
    usdt: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", name: "Tether USD", symbol: "USDT" },
    usdc: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", name: "USD Coin", symbol: "USDC" },
    weth: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", name: "Wrapped Ether", symbol: "WETH" },
    wbtc: { address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", name: "Wrapped BTC", symbol: "WBTC" },
    eth: { address: "0x0000000000000000000000000000000000000000", name: "Ether", symbol: "ETH" },
    paxg: { address: "0x45804880De22913dAFE09f4980848ECE6EcbAf78", name: "Paxos Gold", symbol: "PAXG" },
    meme: { address: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", name: "Pepe", symbol: "PEPE" },
  };
  const poolOf = (quote: keyof typeof QUOTES, liquidityUsd: number, n: number, over: Record<string, unknown> = {}) => ({
    chainId: "ethereum",
    dexId: "uniswap",
    url: `https://dexscreener.com/ethereum/pool${n}`,
    pairAddress: `0x${n.toString(16).padStart(40, "0")}`,
    baseToken: { address: XAUT, name: "Tether Gold", symbol: "XAUt" },
    quoteToken: QUOTES[quote],
    priceUsd: "3691.63",
    volume: { h24: 1000 },
    liquidity: { usd: liquidityUsd },
    ...over,
  });
  const recorded = [
    poolOf("usdt", 1_607_210.52, 1),
    poolOf("paxg", 6_029_849.14, 2), // a gold-for-gold pool: not a stablecoin or a major
    poolOf("weth", 1_363_696.33, 3),
    poolOf("wbtc", 375_948.24, 4),
    poolOf("eth", 153_515.46, 5), // Uniswap v4: the native coin as the zero address
    poolOf("usdc", 464_515.92, 6),
  ];

  it("sums the pools whose other side is a stablecoin or a major, and counts them", () => {
    expect(poolDepth("ethereum", XAUT, recorded)).toEqual({ poolsUsd: 3_964_886.47, poolCount: 5 });
  });

  it("leaves out meme-paired pools (NVDAon on BNB: $161k of pools, nearly all against one meme coin)", () => {
    const pools = [poolOf("meme", 158_000, 7), poolOf("usdt", 3_200, 8)];
    expect(poolDepth("ethereum", XAUT, pools)).toEqual({ poolsUsd: 3_200, poolCount: 1 });
  });

  it("counts a pool where the token is the quote side, once per pool, and ignores other chains and pools without liquidity", () => {
    const asQuote = poolOf("usdc", 50_000, 9, {
      baseToken: QUOTES.usdc,
      quoteToken: { address: XAUT, name: "Tether Gold", symbol: "XAUt" },
      priceUsd: "1",
      liquidity: { base: 25_000, quote: 6.77, usd: 50_000 },
    });
    const pools = [asQuote, poolOf("usdt", 10_000, 10), poolOf("usdt", 10_000, 10), poolOf("usdt", 99_000, 11, { chainId: "bsc" }), poolOf("usdt", 0, 12)];
    expect(poolDepth("ethereum", XAUT.toLowerCase(), pools)).toEqual({ poolsUsd: 60_000, poolCount: 2 });
  });

  it("uses each chain's own coins: Solana's wrapped SOL counts, the same address on another chain does not", () => {
    const MINT = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
    const sol = (quote: string, liquidityUsd: number, n: number) => ({
      chainId: "solana",
      pairAddress: `pool${n}`,
      baseToken: { address: MINT, name: "NVDAx", symbol: "NVDAx" },
      quoteToken: { address: quote, name: "q", symbol: "q" },
      liquidity: { usd: liquidityUsd },
    });
    const pools = [
      sol("So11111111111111111111111111111111111111112", 100_000, 1),
      sol("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 3_800_000, 2),
      sol("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 900_000, 3), // BONK
    ];
    expect(poolDepth("solana", MINT, pools)).toEqual({ poolsUsd: 3_900_000, poolCount: 2 });
    expect(poolDepth("ethereum", MINT, pools)).toEqual({ poolsUsd: 0, poolCount: 0 });
  });

  it("fetchMarketData reads each found token's pool list with pools: true, and keeps liquidityUsd as the deepest pool", async () => {
    const fetchMock = mockFetch((url) =>
      url.includes("/token-pairs/v1/") ? json(recorded) : json([{ ...poolOf("usdt", 1_607_210.52, 1), pairAddress: undefined }]),
    );
    const market = await fetchMarketData("ethereum", [XAUT], { ...FAST, pools: true });

    expect(requestedUrls(fetchMock)).toEqual([
      `https://api.dexscreener.com/tokens/v1/ethereum/${XAUT.toLowerCase()}`,
      `https://api.dexscreener.com/token-pairs/v1/ethereum/${XAUT.toLowerCase()}`,
    ]);
    expect(market.get(XAUT.toLowerCase())).toMatchObject({ liquidityUsd: 1_607_210.52, poolsUsd: 3_964_886.47, poolCount: 5 });
  });

  it("reads no pool lists unless asked", async () => {
    const fetchMock = mockFetch(() => json([poolOf("usdt", 10_000, 1)]));
    const market = await fetchMarketData("ethereum", [XAUT], FAST);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(market.get(XAUT.toLowerCase())?.poolsUsd).toBeUndefined();
  });

  it("a pool list that fails leaves the sums unset and says why; a 429 stops the rest", async () => {
    const A = `0x${"a".repeat(40)}`;
    const B = `0x${"b".repeat(40)}`;
    const C = `0x${"c".repeat(40)}`;
    const fetchMock = mockFetch((url) => {
      if (!url.includes("/token-pairs/v1/"))
        return json([A, B, C].map((base) => poolOf("usdt", 5_000, 1, { baseToken: { address: base, symbol: "T", name: "T" } })));
      return url.endsWith(A) ? json({}, 500) : json({}, 429);
    });
    const { errors, onError } = errorCollector();
    const market = await fetchMarketData("ethereum", [A, B, C], { ...FAST, pools: true, onError });

    expect(market.size).toBe(3);
    expect([...market.values()].every((m) => m.poolsUsd === undefined && m.liquidityUsd === 5_000)).toBe(true);
    expect(errors).toEqual(["dexscreener: HTTP 500", "dexscreener: HTTP 429"]);
    // A was tried (500), B hit the limit (429), C was never asked.
    expect(requestedUrls(fetchMock).filter((u) => u.includes("/token-pairs/v1/"))).toHaveLength(2);
  });
});
