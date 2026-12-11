import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchMarketData, searchTokens } from "../../src/tokens/providers/dexscreener.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const PEPE = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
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
    pairAddress: "0xpair",
    baseToken: { address: init.base, name: init.name ?? "Token", symbol: init.symbol ?? "TKN" },
    quoteToken: { address: init.quote ?? WETH, name: "Wrapped Ether", symbol: "WETH" },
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
        pair({ base: PEPE, liquidityUsd: 100, volume24h: 10, url: "https://dexscreener.com/ethereum/low-vol" }),
        pair({ base: PEPE, liquidityUsd: 100, volume24h: 500, url: "https://dexscreener.com/ethereum/high-vol" }),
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
