import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchXStockMultiplier, fetchXStockReferencePrice, fetchXStocks } from "../../src/tokens/providers/xstocks.ts";
import { fetchOndoReferencePrice, fetchOndoStocks } from "../../src/tokens/providers/ondo.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const FAST = { minIntervalMs: 0 };
const XS = "https://api.xstocks.fi";
const ONDO_LIST = "https://raw.githubusercontent.com/ondoprotocol/ondo-global-markets-token-list/main/tokenlist.json";
const JUP = "https://api.jup.ag/tokens/v2/tag?query=verified";

const TSLAX_ETH = "0xC9d0Dd3dFf7eF6aA2c5C5BCb1cD2A1b1e5F0d1B3";
const TSLAX_SOL = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";

function xNode(overrides: Record<string, unknown> = {}) {
  return {
    id: "1",
    name: "Tesla xStock",
    symbol: "TSLAx",
    allowedOperations: ["Issuance", "Redemption", "Bridge"],
    isin: "CH1412858490",
    underlyingSymbol: "TSLA",
    underlyingIsin: "US88160R1014",
    logo: "https://xstocks-metadata.backed.fi/logos/tokens/TSLAx.png",
    isTradingHalted: false,
    deployments: [
      { address: TSLAX_ETH, network: "Ethereum", wrapperAddressV2: "0x0" },
      { address: "0x1111111111111111111111111111111111111111", network: "BinanceSmartChain" },
      { address: `svm:${TSLAX_SOL}`, network: "Solana" },
      { address: "0x2222222222222222222222222222222222222222", network: "Arbitrum" },
      { address: "ton:EQAwozld9EzssJd9I48v1hws4wFg_8DuhkB7YeNq_23hLJWs", network: "Ton" },
    ],
    ...overrides,
  };
}

describe("fetchXStocks", () => {
  it("maps deployments on our chains, strips svm:, lowercases EVM and leaves decimals null", async () => {
    const fetchMock = mockFetch(() => json({ nodes: [xNode()], page: { currentPage: 0, hasNextPage: false } }));
    const seeds = await fetchXStocks(FAST);

    expect(requestedUrls(fetchMock)).toEqual([`${XS}/api/v1/token?pageSize=500&page=0`, `${XS}/api/v2/public/assets?pageSize=100&page=0`]);
    expect(seeds.map((s) => [s.chain, s.address])).toEqual([
      ["ethereum", TSLAX_ETH.toLowerCase()],
      ["bsc", "0x1111111111111111111111111111111111111111"],
      ["solana", TSLAX_SOL],
    ]);
    expect(seeds[0]).toEqual({
      chain: "ethereum",
      address: TSLAX_ETH.toLowerCase(),
      symbol: "TSLAx",
      name: "Tesla xStock",
      decimals: null,
      logoUrl: "https://xstocks-metadata.backed.fi/logos/tokens/TSLAx.png",
      source: "xstocks",
      verified: true,
      tags: ["stock", "xstocks"],
      stock: {
        provider: "xstocks",
        ticker: "TSLA",
        isin: "CH1412858490",
        underlyingIsin: "US88160R1014",
        listing: { country: "US", mic: null },
        halted: false,
      },
    });
  });

  it("carries the halted flag and tolerates missing optional fields", async () => {
    mockFetch(() =>
      json({
        nodes: [xNode({ symbol: "Tx", name: "AT&T xStock", isin: null, underlyingSymbol: null, logo: null, isTradingHalted: true })],
        page: { currentPage: 0, hasNextPage: false },
      }),
    );
    const [first] = await fetchXStocks(FAST);
    expect(first).toMatchObject({ symbol: "Tx", logoUrl: null, stock: { ticker: "Tx", isin: null, halted: true } });
  });

  it("walks every page until hasNextPage is false and skips malformed nodes and addresses", async () => {
    const fetchMock = mockFetch((url) => {
      const page = Number(new URL(url).searchParams.get("page"));
      const node =
        page === 0
          ? xNode()
          : xNode({
              symbol: "AAPLx",
              name: "Apple xStock",
              underlyingSymbol: "AAPL",
              deployments: [
                { address: "not-an-address", network: "Ethereum" },
                { address: "0x3333333333333333333333333333333333333333", network: "Ethereum" },
              ],
            });
      return json({ nodes: [node, { broken: true }], page: { currentPage: page, hasNextPage: page < 1 } });
    });
    const seeds = await fetchXStocks(FAST);

    expect(requestedUrls(fetchMock).filter((u) => u.includes("/api/v1/token"))).toHaveLength(2);
    expect(requestedUrls(fetchMock).filter((u) => u.includes("/api/v2/public/assets"))).toHaveLength(2);
    expect(seeds.map((s) => `${s.symbol}@${s.chain}`)).toEqual(["TSLAx@ethereum", "TSLAx@bsc", "TSLAx@solana", "AAPLx@ethereum"]);
  });

  it("keeps what it has when a later page fails and reports the error", async () => {
    let call = 0;
    mockFetch(() => (++call === 1 ? json({ nodes: [xNode()], page: { currentPage: 0, hasNextPage: true } }) : json({}, 503)));
    const { errors, onError } = errorCollector();
    const seeds = await fetchXStocks({ ...FAST, onError });
    expect(seeds).toHaveLength(3);
    expect(errors).toEqual(["xstocks: HTTP 503", "xstocks-listings: HTTP 503"]);
  });

  it("returns [] and reports an error on a bad shape", async () => {
    mockFetch(() => json({ items: [] }));
    const { errors, onError } = errorCollector();
    expect(await fetchXStocks({ ...FAST, onError })).toEqual([]);
    expect(errors[0]).toMatch(/^xstocks: unexpected response/);
  });
});

describe("xStocks multiplier and reference price", () => {
  it("reads the multiplier for the chain's network name", async () => {
    const fetchMock = mockFetch(() => json({ currentMultiplier: 1, newMultiplier: 0, activationDateTime: 0, reason: null }));
    expect(await fetchXStockMultiplier("TSLAx", "bsc", FAST)).toEqual({ current: 1, next: null, activation: null, reason: null });
    await fetchXStockMultiplier("TSLAx", "solana", FAST);
    await fetchXStockMultiplier("TSLAx", "ethereum", FAST);
    expect(requestedUrls(fetchMock)).toEqual([
      `${XS}/api/v2/public/assets/TSLAx/multiplier?network=BinanceSmartChain`,
      `${XS}/api/v2/public/assets/TSLAx/multiplier?network=Solana`,
      `${XS}/api/v2/public/assets/TSLAx/multiplier?network=Ethereum`,
    ]);
  });

  it("reports a scheduled multiplier change", async () => {
    mockFetch(() => json({ currentMultiplier: 1, newMultiplier: 2, activationDateTime: 1_800_000_000, reason: "2-for-1 split" }));
    expect(await fetchXStockMultiplier("NVDAx", "solana", FAST)).toEqual({ current: 1, next: 2, activation: 1_800_000_000, reason: "2-for-1 split" });
  });

  it("returns the quote as the reference price", async () => {
    const fetchMock = mockFetch(() => json({ quote: 352.675 }));
    expect(await fetchXStockReferencePrice("TSLAx", FAST)).toBe(352.675);
    expect(requestedUrls(fetchMock)).toEqual([`${XS}/api/v2/public/assets/TSLAx/price-data`]);
  });

  it("treats 404 as no data without an error, reports other failures, and never sends odd symbols", async () => {
    const fetchMock = mockFetch((url) => (url.includes("NOPEx") ? new Response(null, { status: 404 }) : json({}, 500)));
    const { errors, onError } = errorCollector();

    expect(await fetchXStockReferencePrice("NOPEx", { ...FAST, onError })).toBeNull();
    expect(errors).toEqual([]);
    expect(await fetchXStockReferencePrice("TSLAx", { ...FAST, onError })).toBeNull();
    expect(errors).toEqual(["xstocks-price: HTTP 500"]);

    fetchMock.mockClear();
    expect(await fetchXStockReferencePrice("../../admin", FAST)).toBeNull();
    expect(await fetchXStockMultiplier("a/b", "solana", FAST)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchOndoStocks", () => {
  const ondoList = {
    name: "Ondo Tokenized Stocks List",
    tokens: [
      { chainId: 1, address: "0xAcE8E719899F6E91831B18AE746C9A965c2119F1", name: "Ondo U.S. Dollar Token", symbol: "USDon", decimals: 18, tags: ["ondo"] },
      {
        chainId: 1,
        address: "0x9DCf7f739B8C0270E2FC0Cc8D0DaBe355a150dBa",
        name: "iShares Russell 2000 Value ETF (Ondo Tokenized)",
        symbol: "IWNon",
        decimals: 18,
        logoURI: "https://cdn.ondo.finance/iwnon.png",
        tags: ["ondo"],
      },
      { chainId: 56, address: "0x3807562A482B824C08A564DFefcc471806d3E00a", name: "NVIDIA (Ondo Tokenized)", symbol: "NVDAon", decimals: 18, tags: ["ondo"] },
      { chainId: 1, address: "0x4444444444444444444444444444444444444444", name: "Ondo U.S. Dollar Yield", symbol: "USDY", decimals: 18, tags: ["ondo"] },
      { chainId: 137, address: "0x5555555555555555555555555555555555555555", name: "Polygon token", symbol: "POLYon", decimals: 18 },
    ],
  };
  const NVDA_SOL = "gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo";
  const CLONE = "FakeNVDAondo1111111111111111111111111111111";
  const jupiter = [
    {
      id: NVDA_SOL,
      name: "NVIDIA (Ondo Tokenized)",
      symbol: "NVDAon",
      icon: "https://static.jup.ag/nvda.webp",
      decimals: 9,
      isVerified: true,
      tags: ["verified", "ondo", "stocks"],
    },
    { id: CLONE, name: "NVIDIA (Ondo Tokenized)", symbol: "NVDAon", decimals: 9, isVerified: false, tags: ["ondo"] },
    { id: "So11111111111111111111111111111111111111112", name: "Wrapped SOL", symbol: "SOL", decimals: 9, isVerified: true, tags: ["verified"] },
  ];

  it("combines Ondo's EVM list with verified, ondo-tagged Jupiter mints", async () => {
    mockFetch((url) => (url === ONDO_LIST ? json(ondoList) : json(jupiter)));
    const seeds = await fetchOndoStocks();

    expect(seeds.map((s) => `${s.symbol}@${s.chain}`)).toEqual(["IWNon@ethereum", "NVDAon@bsc", "NVDAon@solana"]);
    expect(seeds[0]).toEqual({
      chain: "ethereum",
      address: "0x9dcf7f739b8c0270e2fc0cc8d0dabe355a150dba",
      symbol: "IWNon",
      name: "iShares Russell 2000 Value ETF (Ondo Tokenized)",
      decimals: 18,
      logoUrl: "https://cdn.ondo.finance/iwnon.png",
      source: "ondo",
      verified: true,
      tags: ["stock", "ondo"],
      stock: { provider: "ondo", ticker: "IWN", isin: null, halted: false },
    });
    expect(seeds[2]).toMatchObject({ address: NVDA_SOL, source: "jupiter", decimals: 9, stock: { provider: "ondo", ticker: "NVDA" } });
    expect(seeds.some((s) => s.address === CLONE)).toBe(false);
  });

  it("reuses already fetched Solana seeds instead of downloading Jupiter again", async () => {
    const fetchMock = mockFetch((url) => (url === ONDO_LIST ? json(ondoList) : json(jupiter)));
    const solanaTokens = [
      {
        chain: "solana" as const,
        address: NVDA_SOL,
        symbol: "NVDAon",
        name: "NVIDIA",
        decimals: 9,
        logoUrl: null,
        source: "jupiter",
        verified: true,
        tags: ["ondo"],
      },
      {
        chain: "solana" as const,
        address: CLONE,
        symbol: "NVDAon",
        name: "Clone",
        decimals: 9,
        logoUrl: null,
        source: "jupiter",
        verified: false,
        tags: ["ondo"],
      },
    ];
    const seeds = await fetchOndoStocks({ solanaTokens });

    expect(requestedUrls(fetchMock)).toEqual([ONDO_LIST]);
    expect(seeds.filter((s) => s.chain === "solana").map((s) => s.address)).toEqual([NVDA_SOL]);
  });

  it("still returns the other source when one fails", async () => {
    const fetchMock = mockFetch((url) => (url === ONDO_LIST ? json({}, 502) : json(jupiter)));
    const { errors, onError } = errorCollector();
    const seeds = await fetchOndoStocks({ onError });

    expect(seeds.map((s) => s.chain)).toEqual(["solana"]);
    expect(errors).toEqual(["ondo: HTTP 502"]);
    expect(requestedUrls(fetchMock)).toContain(JUP);
  });
});

describe("fetchOndoReferencePrice", () => {
  it("uses the xStocks price of the same ticker and skips tickers xStocks does not list", async () => {
    const fetchMock = mockFetch(() => json({ quote: 133.4375 }));
    expect(await fetchOndoReferencePrice("NVDA", FAST)).toBe(133.4375);
    expect(requestedUrls(fetchMock)).toEqual([`${XS}/api/v2/public/assets/NVDAx/price-data`]);

    fetchMock.mockClear();
    const known = new Set(["TSLAx"]);
    expect(await fetchOndoReferencePrice("IWN", { ...FAST, xStockSymbols: known })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await fetchOndoReferencePrice("TSLA", { ...FAST, xStockSymbols: known })).toBe(133.4375);
  });
});
