import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE } from "@diversify/shared";
import { coinQuotes, fetchCoinGeckoQuotes, fetchCoinGeckoTop, mapRankedAssets } from "../../src/tokens/providers/coingecko.ts";
import { getJson } from "../../src/tokens/providers/http.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const CG = "https://api.coingecko.com/api/v3";
const FAST = { minIntervalMs: 0, retryDelayMs: 0 };

const USDC_ETH_MIXED = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BNB_ERC20 = "0xB8c77482e45F1F44dE1745F52C74426C631bDD52";
const FAKE_USDC = "0xffffffffffffffffffffffffffffffffffffffff";

const market = (id: string, symbol: string, rank: number | null, extra: Record<string, unknown> = {}) => ({
  id,
  symbol,
  name: id,
  image: `https://assets.example/${id}.png`,
  market_cap: 1_000_000 - (rank ?? 0),
  market_cap_rank: rank,
  ...extra,
});

const MARKETS = [
  market("bitcoin", "btc", 1),
  market("ethereum", "eth", 2),
  market("usd-coin", "usdc", 4),
  market("binancecoin", "bnb", 5),
  market("solana", "sol", 7),
  market("outsider", "out", 1500),
];

const COIN_LIST = [
  { id: "bitcoin", symbol: "btc", name: "Bitcoin", platforms: {} },
  {
    id: "ethereum",
    symbol: "eth",
    name: "Ethereum",
    platforms: { "binance-smart-chain": "0x2170ed0880ac9a755fd29b2688956bd959f933f8", ethereum: "0x1111111111111111111111111111111111111111" },
  },
  {
    id: "usd-coin",
    symbol: "usdc",
    name: "USDC",
    platforms: {
      ethereum: USDC_ETH_MIXED,
      solana: USDC_SOL,
      tron: "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8",
      "polygon-pos": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
    },
  },
  { id: "binancecoin", symbol: "bnb", name: "BNB", platforms: { ethereum: BNB_ERC20, "binance-smart-chain": "0x4444444444444444444444444444444444444444" } },
  { id: "solana", symbol: "sol", name: "Solana", platforms: {} },
  { id: "outsider", symbol: "out", name: "Outsider", platforms: { ethereum: "0x5555555555555555555555555555555555555555" } },
  { id: "unranked", symbol: "usdc", name: "USD Coin lookalike", platforms: { ethereum: FAKE_USDC } },
];

const keyOf = (r: { chain: string; address: string }) => `${r.chain}:${r.address}`;

describe("mapRankedAssets", () => {
  it("ranks CoinGecko's canonical contracts only, lowercasing EVM and keeping Solana mints as they are", () => {
    const ranked = mapRankedAssets(MARKETS, COIN_LIST);
    const usdc = ranked.filter((r) => r.coingeckoId === "usd-coin");
    expect(usdc.map(keyOf)).toEqual([`ethereum:${USDC_ETH_MIXED.toLowerCase()}`, `solana:${USDC_SOL}`]);
    expect(usdc[0]).toEqual({
      chain: "ethereum",
      address: USDC_ETH_MIXED.toLowerCase(),
      coingeckoId: "usd-coin",
      rank: 4,
      symbol: "USDC",
      name: "usd-coin",
      logoUrl: "https://assets.example/usd-coin.png",
      marketCapUsd: 999_996,
    });
  });

  it("never ranks a same-symbol token at another address, nor platforms we do not trade on", () => {
    const ranked = mapRankedAssets(MARKETS, COIN_LIST);
    expect(ranked.some((r) => r.address === FAKE_USDC)).toBe(false);
    expect(ranked.every((r) => ["ethereum", "bsc", "solana"].includes(r.chain))).toBe(true);
    expect(ranked.some((r) => r.coingeckoId === "bitcoin")).toBe(false);
  });

  it("maps ETH, BNB and SOL to native on their own chains and skips wrapper contracts listed there", () => {
    const ranked = mapRankedAssets(MARKETS, COIN_LIST);
    const natives = ranked.filter((r) => r.address === NATIVE).map((r) => [r.chain, r.symbol, r.rank]);
    expect(natives).toEqual([
      ["ethereum", "ETH", 2],
      ["bsc", "BNB", 5],
      ["solana", "SOL", 7],
    ]);
    // ETH's contract on Ethereum and BNB's on BSC are not "the" coin; Binance-Peg ETH on BSC and BNB's ERC-20 are.
    expect(ranked.some((r) => r.address === "0x1111111111111111111111111111111111111111")).toBe(false);
    expect(ranked.some((r) => r.address === "0x4444444444444444444444444444444444444444")).toBe(false);
    expect(ranked.find((r) => r.address === "0x2170ed0880ac9a755fd29b2688956bd959f933f8")).toMatchObject({ chain: "bsc", rank: 2 });
    expect(ranked.find((r) => r.address === BNB_ERC20.toLowerCase())).toMatchObject({ chain: "ethereum", rank: 5 });
  });

  it("cuts the ranking at `top` and returns it in rank order", () => {
    const ranked = mapRankedAssets(MARKETS, COIN_LIST, 1000);
    expect(ranked.some((r) => r.coingeckoId === "outsider")).toBe(false);
    expect(ranked.map((r) => r.rank)).toEqual([...ranked.map((r) => r.rank)].sort((a, b) => a - b));
    expect(mapRankedAssets(MARKETS, COIN_LIST, 3).map((r) => r.coingeckoId)).toEqual(["ethereum", "ethereum"]);
  });

  it("keeps the better rank when two coins claim one contract, and falls back to list position without a rank", () => {
    const shared = "0x6666666666666666666666666666666666666666";
    const ranked = mapRankedAssets(
      [market("first", "aaa", null), market("second", "bbb", 9)],
      [
        { id: "second", platforms: { ethereum: shared } },
        { id: "first", platforms: { ethereum: shared } },
      ],
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ coingeckoId: "first", rank: 1 });
  });

  it("skips malformed rows, empty or invalid addresses", () => {
    const ranked = mapRankedAssets(
      [market("ok", "ok", 1), { id: 5 }, "junk", market("nolist", "nl", 2)],
      [{ id: "ok", platforms: { ethereum: "", solana: "0xnot-solana", "binance-smart-chain": null } }, { oops: true }, { id: "nolist" }],
    );
    expect(ranked).toEqual([]);
  });
});

function pageRows(page: number, size = 250) {
  return Array.from({ length: size }, (_, i) => market(`coin-${page}-${i}`, `c${i}`, (page - 1) * 250 + i + 1));
}

const listFor = (id: string, address: string) => [{ id, platforms: { ethereum: address } }];

describe("fetchCoinGeckoTop", () => {
  it("reads four market pages of 250, then the platform list, one request at a time", async () => {
    const fetchMock = mockFetch((url) => {
      if (url.includes("/coins/markets")) return json(pageRows(Number(new URL(url).searchParams.get("page"))));
      return json(listFor("coin-4-249", USDC_ETH_MIXED));
    });
    const ranked = (await fetchCoinGeckoTop(FAST))?.assets;

    expect(requestedUrls(fetchMock)).toEqual([
      ...[1, 2, 3, 4].map((p) => `${CG}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${p}`),
      `${CG}/coins/list?include_platform=true`,
    ]);
    expect(ranked).toHaveLength(1);
    expect(ranked?.[0]).toMatchObject({ chain: "ethereum", address: USDC_ETH_MIXED.toLowerCase(), rank: 1000 });
  });

  it("sends the demo key only when one is configured", async () => {
    const fetchMock = mockFetch((url) => (url.includes("/coins/markets") ? json(pageRows(1)) : json([])));
    const headersOf = (i: number) => (fetchMock.mock.calls[i] as unknown as [string, RequestInit])[1].headers as Record<string, string>;

    await fetchCoinGeckoTop({ ...FAST, top: 250 });
    expect(headersOf(0)).not.toHaveProperty("x-cg-demo-api-key");

    await fetchCoinGeckoTop({ ...FAST, top: 250, apiKey: "CG-demo" });
    expect(headersOf(2)["x-cg-demo-api-key"]).toBe("CG-demo");
  });

  it("a page a few rows short is read on; a page cut short is a failure, not the end of the ranking", async () => {
    let size = 249;
    const fetchMock = mockFetch((url) =>
      url.includes("/coins/markets") ? json(pageRows(Number(new URL(url).searchParams.get("page")), size)) : json(listFor("coin-1-0", USDC_ETH_MIXED)),
    );
    expect((await fetchCoinGeckoTop(FAST))?.assets).toHaveLength(1);
    expect(requestedUrls(fetchMock)).toHaveLength(5);

    size = 120;
    const { errors, onError } = errorCollector();
    expect(await fetchCoinGeckoTop({ ...FAST, onError })).toBeNull();
    expect(errors).toEqual(["coingecko-markets: only 120 rows on page 1"]);
  });

  it("retries HTTP 429 with back-off and then succeeds", async () => {
    let calls = 0;
    const fetchMock = mockFetch((url) => {
      if (url.includes("/coins/markets")) return ++calls <= 2 ? json({ status: "rate limited" }, 429) : json(pageRows(1));
      return json(listFor("coin-1-0", USDC_ETH_MIXED));
    });
    const { errors, onError } = errorCollector();
    const ranked = (await fetchCoinGeckoTop({ ...FAST, top: 250, onError }))?.assets;

    expect(requestedUrls(fetchMock).filter((u) => u.includes("/coins/markets"))).toHaveLength(3);
    expect(ranked).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("gives up after the retries and reports, returning null so old ranks survive", async () => {
    const fetchMock = mockFetch(() => json({}, 429));
    const { errors, onError } = errorCollector();
    expect(await fetchCoinGeckoTop({ ...FAST, maxRetries: 2, onError })).toBeNull();
    expect(requestedUrls(fetchMock)).toHaveLength(3);
    expect(errors).toEqual(["coingecko-markets: HTTP 429"]);
  });

  it("is all or nothing: a failing later page, a failing list or a truncated ranking yield null", async () => {
    const { errors, onError } = errorCollector();

    mockFetch((url) => (Number(new URL(url).searchParams.get("page")) === 3 ? json({}, 500) : json(pageRows(1))));
    expect(await fetchCoinGeckoTop({ ...FAST, onError })).toBeNull();

    mockFetch((url) => (url.includes("/coins/markets") ? json(pageRows(1)) : json({}, 503)));
    expect(await fetchCoinGeckoTop({ ...FAST, top: 250, onError })).toBeNull();

    const fetchMock = mockFetch(() => json(pageRows(1, 10)));
    expect(await fetchCoinGeckoTop({ ...FAST, onError })).toBeNull();
    expect(requestedUrls(fetchMock)).toHaveLength(1);

    expect(errors).toEqual(["coingecko-markets: HTTP 500", "coingecko-list: HTTP 503", "coingecko-markets: only 10 rows on page 1"]);
  });

  it("rejects a response that is not a JSON array", async () => {
    mockFetch(() => json({ error: "nope" }));
    const { errors, onError } = errorCollector();
    expect(await fetchCoinGeckoTop({ ...FAST, onError })).toBeNull();
    expect(errors[0]).toMatch(/^coingecko-markets: unexpected response/);
  });
});

describe("getJson size cap", () => {
  it("fails on a body over maxBytes and still reads one under it", async () => {
    mockFetch(() => json({ items: Array.from({ length: 200 }, (_, i) => `item-${i}`) }));
    const Doc = z.object({ items: z.array(z.string()) });

    const small = await getJson("https://x.example/doc", Doc, "doc", 5_000, { maxBytes: 100 });
    expect(small).toEqual({ ok: false, status: null, error: "doc: response larger than 100 bytes" });

    const ok = await getJson("https://x.example/doc", Doc, "doc", 5_000, { maxBytes: 100_000 });
    expect(ok.ok && ok.data.items.length).toBe(200);
  });
});

describe("CoinGecko market figures", () => {
  const AT = "2026-12-19T18:00:00.000Z";

  it("keeps price, market cap, every venue's volume and 24h change per coin, as of CoinGecko's own update time", () => {
    const quotes = coinQuotes(
      [
        market("ethereum", "eth", 2, {
          current_price: 3412.5,
          market_cap: 4.1e11,
          total_volume: 2.2e10,
          price_change_percentage_24h: 1.8,
          last_updated: "2026-12-19T17:58:01.123Z",
        }),
        market("no-time", "nt", 3, { current_price: 1, last_updated: "garbage" }),
        market("no-price", "np", 4, { current_price: null }),
        market("zero", "z", 5, { current_price: 0 }),
        { id: 7 },
      ],
      AT,
    );
    expect([...quotes.keys()]).toEqual(["ethereum", "no-time"]);
    expect(quotes.get("ethereum")).toEqual({
      priceUsd: 3412.5,
      marketCapUsd: 4.1e11,
      volume24hUsd: 2.2e10,
      change24hPct: 1.8,
      scope: "asset",
      source: "coingecko",
      asOf: "2026-12-19T17:58:01.123Z",
    });
    expect(quotes.get("no-time")?.asOf).toBe(AT);
  });

  it("a malformed figure drops that figure only, never the coin's rank; a future update time counts as the fetch time", () => {
    const rows = [market("ethereum", "eth", 2, { current_price: 3400, total_volume: "1000", market_cap: "x", last_updated: "2027-06-01T00:00:00Z" })];
    expect(mapRankedAssets(rows, [{ id: "ethereum", platforms: {} }])).toHaveLength(1);
    expect(coinQuotes(rows, AT).get("ethereum")).toMatchObject({ priceUsd: 3400, volume24hUsd: null, marketCapUsd: null, asOf: AT });
  });

  it("the ranking returns the quotes of the same pages", async () => {
    mockFetch((url) =>
      url.includes("/coins/markets") ? json(pageRows(1).map((r) => ({ ...r, current_price: 2 }))) : json(listFor("coin-1-0", USDC_ETH_MIXED)),
    );
    const top = await fetchCoinGeckoTop({ ...FAST, top: 250 });
    expect(top?.quotes.size).toBe(250);
  });

  it("the sweep reads the market pages only, never the 4 MB coin list; null on a failure", async () => {
    const fetchMock = mockFetch((url) => json(pageRows(Number(new URL(url).searchParams.get("page"))).map((r) => ({ ...r, current_price: 1 }))));
    const quotes = await fetchCoinGeckoQuotes(FAST);
    expect(requestedUrls(fetchMock).every((u) => u.includes("/coins/markets"))).toBe(true);
    expect(requestedUrls(fetchMock)).toHaveLength(4);
    expect(quotes?.size).toBe(1000);

    mockFetch(() => json({}, 500));
    const { errors, onError } = errorCollector();
    expect(await fetchCoinGeckoQuotes({ ...FAST, onError })).toBeNull();
    expect(errors).toEqual(["coingecko-markets: HTTP 500"]);
  });
});
