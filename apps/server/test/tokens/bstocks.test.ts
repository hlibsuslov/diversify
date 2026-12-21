import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { BSTOCKS_LIST_URL, fetchBStocks, parseBStocks } from "../../src/tokens/providers/bstocks.ts";
import { isTrustedIssuer, TokenCatalog } from "../../src/tokens/catalog.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

/** The shape of Binance's list (issuer type 3 = bStocks) with made-up addresses, plus every kind of entry the parser skips. */
const LIST = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/bstocks/list.json"), "utf8")) as { data: unknown[] };

const NVDAB = "0x00000000000000000000000000000000b5700001";
const SNXXB = "0x00000000000000000000000000000000b5700002";
const BRKBB = "0x00000000000000000000000000000000b5700003";
const ZZZZB = "0x00000000000000000000000000000000b5700008";
const QQQB = "0x00000000000000000000000000000000b5700009";
const XSTOCKS_PRICE = (symbol: string) => `https://api.xstocks.fi/api/v2/public/assets/${symbol}/price-data`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("parseBStocks", () => {
  it("keeps BNB Chain entries of issuer type 3 whose symbol is the ticker plus B, once each", () => {
    const seeds = parseBStocks(LIST.data);
    expect(seeds.map((s) => s.symbol)).toEqual(["NVDAB", "SNXXB", "BRKBB", "ZZZZB", "QQQB"]);
    expect(seeds[0]).toEqual({
      chain: "bsc",
      address: NVDAB,
      symbol: "NVDAB",
      name: "NVIDIA (bStocks)",
      decimals: 18,
      logoUrl: null,
      source: "bstocks",
      verified: true,
      tags: ["stock", "bstocks"],
      stock: { provider: "bstocks", ticker: "NVDA", isin: null, halted: false, multiplier: Number("1.001901611752538141") },
    });
  });

  it("names a company it knows and falls back to the ticker, keeps share classes, and reads the multiplier and decimals", () => {
    const byAddress = new Map(parseBStocks(LIST.data).map((s) => [s.address, s]));
    expect(byAddress.get(BRKBB)).toMatchObject({ name: "Berkshire Hathaway (bStocks)", stock: { ticker: "BRK.B", multiplier: 1 } });
    expect(byAddress.get(SNXXB)).toMatchObject({ name: "SNXX (bStocks)", stock: { ticker: "SNXX", multiplier: 0.125 } });
    // A multiplier that is not a positive number is unknown, and so are decimals the list leaves out.
    expect(byAddress.get(ZZZZB)?.stock.multiplier).toBeNull();
    expect(byAddress.get(QQQB)).toMatchObject({ name: "Invesco QQQ (bStocks)", decimals: null });
  });

  it("skips Hong Kong listings, other issuers and chains, symbols that don't follow the ticker, and odd shapes", () => {
    const symbols = parseBStocks(LIST.data).map((s) => s.symbol);
    for (const skipped of ["TENCENTB", "NVDAon", "TSLAon", "TSLAx", "MUB", "AAPLB"]) expect(symbols).not.toContain(skipped);
    expect(parseBStocks([null, 7, { type: 3 }])).toEqual([]);
  });
});

describe("fetchBStocks", () => {
  it("reads Binance's own list on www.binance.com, bStocks only", async () => {
    expect(BSTOCKS_LIST_URL).toBe("https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/market/token/rwa/stock/detail/list/ai?type=3");
    const fetchMock = mockFetch(() => json(LIST));
    const seeds = await fetchBStocks();
    expect(requestedUrls(fetchMock)).toEqual([BSTOCKS_LIST_URL]);
    expect(seeds).toHaveLength(5);
  });

  it("returns [] and reports a failure or an unexpected answer", async () => {
    const { errors, onError } = errorCollector();
    mockFetch(() => json({}, 503));
    expect(await fetchBStocks({ onError })).toEqual([]);
    mockFetch(() => json({ code: "000000", data: null }));
    expect(await fetchBStocks({ onError })).toEqual([]);
    expect(errors).toEqual(["bstocks: HTTP 503", "bstocks: unexpected response (data: Invalid input: expected array, received null)"]);
  });

  it("asks nothing when no list is configured", async () => {
    const fetchMock = mockFetch(() => json(LIST));
    expect(await fetchBStocks({ url: null })).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("bStocks in the catalog", () => {
  let store: Store;
  let catalog: TokenCatalog;
  let enabled: ChainKey[];
  /** What Binance's list answers; null fails the request. */
  let list: { data: unknown[] } | null;
  let fetchMock: ReturnType<typeof mockFetch>;

  beforeEach(() => {
    // The issuer's price API gives no quote time: its quote counts as the share price only while the US session is open.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // a Wednesday, 10:00 in New York
    store = new Store(openDb(":memory:"));
    enabled = ["bsc"];
    list = LIST;
    const chains = { enabled: (c: ChainKey) => enabled.includes(c) } as unknown as ChainRegistry;
    catalog = new TokenCatalog(store, chains, new EventBus(store));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    fetchMock = mockFetch((url) => {
      if (url === BSTOCKS_LIST_URL) return list ? json(list) : json({}, 500);
      if (url === XSTOCKS_PRICE("SNXXx")) return json({ quote: 40 });
      if (url === XSTOCKS_PRICE("NVDAx")) return json({ quote: 180 });
      return json({}, 404); // xStocks' and Ondo's own lists: nothing in these tests
    });
  });

  it("stores them as stocks from the bStocks issuer, with the list's decimals and multiplier", async () => {
    await catalog.syncStocks();
    expect(store.getToken("bsc", NVDAB)).toMatchObject({
      assetClass: "stock",
      symbol: "NVDAB",
      name: "NVIDIA (bStocks)",
      decimals: 18,
      tags: ["stock", "bstocks"],
      stock: { provider: "bstocks", ticker: "NVDA", halted: false, multiplier: Number("1.001901611752538141") },
    });
    // No decimals in the list and none known for the issuer: not stored rather than guessed.
    expect(store.getToken("bsc", QQQB)).toBeNull();
  });

  it("asks Binance nothing while BNB Chain is off: bStocks are on BNB Chain only", async () => {
    enabled = ["ethereum"];
    await catalog.syncStocks();
    expect(store.queryTokens({ assetClass: "stock", sort: "symbol", limit: 10, offset: 0 }).total).toBe(0);
    expect(requestedUrls(fetchMock)).not.toContain(BSTOCKS_LIST_URL);
  });

  it("keeps them out of the trusted universe until it is known who can receive them", async () => {
    await catalog.syncStocks();
    const nvdab = store.getToken("bsc", NVDAB)!;
    expect(isTrustedIssuer(nvdab)).toBe(false);
    const q = { chain: "bsc" as const, assetClass: "stock" as const, sort: "symbol" as const, limit: 10, offset: 0 };
    expect(store.queryTokens({ ...q, trusted: true }).total).toBe(0);
    expect(store.queryTokens({ ...q, untrusted: true }).items.map((t) => t.symbol)).toEqual(["BRKBB", "NVDAB", "SNXXB", "ZZZZB"]);
  });

  it("checks the premium against xStocks' share price, counting the multiplier as shares per token", async () => {
    await catalog.syncStocks();
    // An eighth of a share per token: counting a whole share would make the token look 8 times cheaper than it is.
    expect(await catalog.stockReference("bsc", SNXXB)).toMatchObject({ priceUsd: 40, unitsPerToken: 0.125, quote: { source: "xstocks" } });
    // Reinvested dividends: the balance stays raw, so the token is worth that much more (ADR 0010).
    expect(await catalog.stockReference("bsc", NVDAB)).toMatchObject({ priceUsd: 180, unitsPerToken: Number("1.001901611752538141") });
  });

  it("waits a day after a split shows up in the list, whoever read it first, and doesn't believe an absurd multiplier", async () => {
    const withMultiplier = (multiplier: string) => ({
      data: LIST.data.map((e) => (typeof e === "object" && e && "symbol" in e && e.symbol === "NVDAB" ? { ...e, multiplier } : e)),
    });
    await catalog.syncStocks();
    expect((await catalog.stockReference("bsc", NVDAB))?.unitsPerToken).toBeCloseTo(1.0019, 4);
    list = withMultiplier("8");
    await catalog.syncStocks(); // the list sync stores the new ratio before any check read it
    expect(await catalog.stockReference("bsc", NVDAB)).toBeNull();
    expect(catalog.referenceFailure("bsc", NVDAB)).toMatchObject({ code: "corporate_action", untilMs: Date.now() + 24 * 3_600_000 });
    vi.setSystemTime(new Date(Date.now() + 24 * 3_600_000 + 60_000));
    expect((await catalog.stockReference("bsc", NVDAB))?.unitsPerToken).toBe(8);
    list = withMultiplier("1000");
    vi.setSystemTime(new Date(Date.now() + 6 * 60_000));
    expect(await catalog.stockReference("bsc", NVDAB)).toBeNull();
    vi.setSystemTime(new Date(Date.now() + 24 * 3_600_000 + 60_000));
    expect((await catalog.stockReference("bsc", NVDAB))?.unitsPerToken).toBe(1);
  });

  it("reads the multiplier again once its last reading is five minutes old, and has no reference when the list can't say", async () => {
    await catalog.syncStocks();
    list = { data: LIST.data.map((e) => (typeof e === "object" && e && "symbol" in e && e.symbol === "SNXXB" ? { ...e, multiplier: "0.1" } : e)) };
    expect((await catalog.stockReference("bsc", SNXXB))?.unitsPerToken).toBe(0.1);

    vi.setSystemTime(new Date(Date.now() + 6 * 60_000));
    list = null;
    expect(await catalog.stockReference("bsc", SNXXB)).toBeNull();
    expect(store.getToken("bsc", SNXXB)?.stock?.multiplier).toBeNull();
  });
});
