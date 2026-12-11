import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchTokenList } from "../../src/tokens/providers/tokenLists.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const UNI = "https://tokens.uniswap.org";
const CAKE = "https://tokens.pancakeswap.finance/pancakeswap-extended.json";
const JUP = "https://api.jup.ag/tokens/v2/tag?query=verified";
const CG_ETH = "https://tokens.coingecko.com/uniswap/all.json";

const WETH_MIXED = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const PEPE = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";

describe("fetchTokenList: Ethereum / Sepolia (Uniswap default list)", () => {
  const uniswapList = {
    name: "Uniswap Labs Default",
    tokens: [
      { chainId: 1, address: WETH_MIXED, name: "Wrapped Ether", symbol: "WETH", decimals: 18, logoURI: "https://example.com/weth.png" },
      {
        chainId: 1,
        address: PEPE,
        name: "Pepe",
        symbol: "PEPE",
        decimals: 18,
        logoURI: "ipfs://QmXttGpZrECX5qCyXbBQiqgQNytVGeZW5Anewvh2jc4psg",
        tags: ["Meme", "meme"],
      },
      { chainId: 1, address: "0x1111111111111111111111111111111111111111", name: "No logo", symbol: "NL", decimals: 6 },
      { chainId: 56, address: "0x2222222222222222222222222222222222222222", name: "On BSC", symbol: "BSC", decimals: 18 },
      { chainId: 1, address: "not-an-address", name: "Broken", symbol: "BAD", decimals: 18 },
      { chainId: 1, address: "0x3333333333333333333333333333333333333333", name: "Bad decimals", symbol: "BD", decimals: -1 },
      {
        chainId: 1,
        address: "0x4444444444444444444444444444444444444444",
        name: "Http logo",
        symbol: "HL",
        decimals: 18,
        logoURI: "http://insecure.example/x.png",
      },
      { chainId: 1, address: "0x5555555555555555555555555555555555555555", name: "Spoof", symbol: "\u202ETEST\u200B", decimals: 18 },
      { chainId: 11155111, address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", name: "Uniswap", symbol: "UNI", decimals: 18 },
    ],
  };

  it("keeps only the chain's tokens, lowercases addresses and normalises logos, tags and text", async () => {
    mockFetch(() => json(uniswapList));
    const seeds = await fetchTokenList("ethereum");

    expect(seeds.map((s) => s.symbol)).toEqual(["WETH", "PEPE", "NL", "HL", "TEST"]);
    expect(seeds[0]).toEqual({
      chain: "ethereum",
      address: WETH_MIXED.toLowerCase(),
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
      logoUrl: "https://example.com/weth.png",
      source: "uniswap",
      verified: true,
      tags: [],
    });
    expect(seeds[1]?.logoUrl).toBe("https://ipfs.io/ipfs/QmXttGpZrECX5qCyXbBQiqgQNytVGeZW5Anewvh2jc4psg");
    expect(seeds[1]?.tags).toEqual(["meme"]);
    expect(seeds[2]?.logoUrl).toBeNull();
    expect(seeds[3]?.logoUrl).toBeNull();
  });

  it("serves Sepolia from the same list by chain id", async () => {
    mockFetch(() => json(uniswapList));
    const seeds = await fetchTokenList("sepolia");
    expect(seeds.map((s) => [s.chain, s.symbol])).toEqual([["sepolia", "UNI"]]);
  });
});

describe("fetchTokenList: BSC", () => {
  it("reads the PancakeSwap extended list for chain 56", async () => {
    const fetchMock = mockFetch(() =>
      json({
        name: "PancakeSwap Extended",
        tokens: [
          {
            chainId: 56,
            address: "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82",
            name: "PancakeSwap Token",
            symbol: "CAKE",
            decimals: 18,
            logoURI: "https://tokens.pancakeswap.finance/images/cake.png",
          },
          { chainId: 8453, address: "0x6666666666666666666666666666666666666666", name: "Base token", symbol: "BASE", decimals: 18 },
        ],
      }),
    );
    const seeds = await fetchTokenList("bsc");

    expect(requestedUrls(fetchMock)).toEqual([CAKE]);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]).toMatchObject({ chain: "bsc", address: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", source: "pancakeswap", verified: true });
  });
});

describe("fetchTokenList: Solana (Jupiter verified)", () => {
  const SOL = "So11111111111111111111111111111111111111112";
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  it("maps Jupiter tokens, drops the verified tag and skips deprecated or invalid entries", async () => {
    const fetchMock = mockFetch(() =>
      json([
        {
          id: SOL,
          name: "Wrapped SOL",
          symbol: "SOL",
          icon: "https://static.jup.ag/sol.webp",
          decimals: 9,
          isVerified: true,
          tags: ["verified", "community"],
          usdPrice: 60,
        },
        { id: USDC, name: "USD Coin", symbol: "USDC", decimals: 6, isVerified: true, tags: ["verified", "stable"] },
        { id: "5ngSwzPywJiTmdBoTpMUJaDBtFhaT4HDfeELkNP7eHr8", name: "Old", symbol: "OLD", decimals: 6, tags: ["verified", "deprecated"] },
        { id: "short", name: "Bad mint", symbol: "BAD", decimals: 6 },
        { id: "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", name: "Unverified flag", symbol: "UF", decimals: 8, isVerified: false },
      ]),
    );
    const seeds = await fetchTokenList("solana");

    expect(requestedUrls(fetchMock)).toEqual([JUP]);
    expect(seeds.map((s) => s.symbol)).toEqual(["SOL", "USDC", "UF"]);
    expect(seeds[0]).toEqual({
      chain: "solana",
      address: SOL,
      symbol: "SOL",
      name: "Wrapped SOL",
      decimals: 9,
      logoUrl: "https://static.jup.ag/sol.webp",
      source: "jupiter",
      verified: true,
      tags: ["community"],
    });
    expect(seeds[1]?.tags).toEqual(["stable"]);
    expect(seeds[1]?.logoUrl).toBeNull();
    expect(seeds[2]?.verified).toBe(false);
  });
});

describe("fetchTokenList: failures and edge cases", () => {
  it("returns an empty list and reports an error on HTTP failure", async () => {
    mockFetch(() => json({ error: "down" }, 503));
    const { errors, onError } = errorCollector();
    expect(await fetchTokenList("ethereum", { onError })).toEqual([]);
    expect(errors).toEqual(["uniswap: HTTP 503"]);
  });

  it("returns an empty list when the request throws or times out", async () => {
    mockFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const { errors, onError } = errorCollector();
    expect(await fetchTokenList("solana", { onError, timeoutMs: 1234 })).toEqual([]);
    expect(errors).toEqual(["jupiter: timed out after 1234 ms"]);
  });

  it("rejects responses of the wrong shape", async () => {
    mockFetch(() => json({ tokens: "nope" }));
    const { errors, onError } = errorCollector();
    expect(await fetchTokenList("bsc", { onError })).toEqual([]);
    expect(errors[0]).toMatch(/^pancakeswap: unexpected response/);
  });

  it("keeps the working source when another one fails", async () => {
    mockFetch((url) => (url === CG_ETH ? json({}, 500) : json({ tokens: [{ chainId: 1, address: PEPE, name: "Pepe", symbol: "PEPE", decimals: 18 }] })));
    const { errors, onError } = errorCollector();
    const seeds = await fetchTokenList("ethereum", { onError, includeCoinGecko: true });
    expect(seeds.map((s) => s.symbol)).toEqual(["PEPE"]);
    expect(errors).toEqual(["coingecko: HTTP 500"]);
  });

  it("does not touch the network for chains without a public list", async () => {
    const fetchMock = mockFetch(() => json({}));
    for (const chain of ["bsc-testnet", "solana-devnet", "mock"] as const) {
      expect(await fetchTokenList(chain)).toEqual([]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches CoinGecko only on request and lets the curated list win duplicates", async () => {
    const fetchMock = mockFetch((url) =>
      url === UNI
        ? json({ tokens: [{ chainId: 1, address: PEPE, name: "Pepe", symbol: "PEPE", decimals: 18 }] })
        : json({
            tokens: [
              { chainId: 1, address: PEPE.toLowerCase(), name: "Pepe (CG)", symbol: "PEPE", decimals: 18 },
              { chainId: 1, address: "0x7777777777777777777777777777777777777777", name: "Only CG", symbol: "OCG", decimals: 9 },
            ],
          }),
    );

    await fetchTokenList("ethereum");
    expect(requestedUrls(fetchMock)).toEqual([UNI]);

    const seeds = await fetchTokenList("ethereum", { includeCoinGecko: true });
    expect(seeds.map((s) => [s.symbol, s.source, s.verified, s.name])).toEqual([
      ["PEPE", "uniswap", true, "Pepe"],
      ["OCG", "coingecko", false, "Only CG"],
    ]);
  });
});
