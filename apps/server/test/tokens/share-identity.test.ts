import { type ChainKey, listingHold, sameShare, type StockInfo, type StockProvider } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { basketAlternatives, representationsOf } from "../../src/engine/representations.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { fetchXStocks } from "../../src/tokens/providers/xstocks.ts";
import { PythReference } from "../../src/tokens/reference-prices.ts";
import { errorCollector, json, mockFetch } from "./mockFetch.ts";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const US = { mic: "XNAS", country: "US" };

/** xStocks' two lists as read on 2026-12-22: v1 has the deployments, v2 the exchange. Addresses are made up. */
function asset(symbol: string, underlyingSymbol: string, underlyingIsin: string | null, n: number, over: Record<string, unknown> = {}) {
  return {
    symbol,
    name: `${symbol} xStock`,
    isin: "CH1412858490",
    underlyingSymbol,
    underlyingIsin,
    allowedOperations: ["Issuance", "Redemption", "Bridge"],
    isTradingHalted: false,
    deployments: [{ address: addr(n), network: "Ethereum" }],
    ...over,
  };
}
const listed = (symbol: string, exchange: Record<string, unknown> | null, mode = "TwentyFourFive") => ({
  symbol,
  underlying: { exchange },
  trading: { tradingHoursMode: mode },
});
const V1 = [
  asset("AI.FRx", "AIP", "FR0000120073", 1),
  asset("TOYOTAx", "7203", "JP3633400001", 2),
  asset("NVDAx", "NVDA", "US67066G1040", 3),
  asset("STx", "ST", "GB00BFMBMT84", 4),
  asset("bNVDA", "NVDA", "US67066G1040", 5),
  asset("KVUEx", "KVUE", "US49177J1025", 6, { allowedOperations: ["Redemption", "Bridge"] }),
  asset("bCSPX", "CSPX.L", "IE00B5BMR087", 7),
];
const V2 = [
  listed("AI.FRx", { mic: "XPAR", country: "FR" }, "MarketHours"),
  listed("TOYOTAx", { mic: "XTKS", country: "JP" }, "MarketHours"),
  listed("NVDAx", US),
  listed("STx", null),
  listed("KVUEx", US),
];
const page = (nodes: unknown[]) => json({ nodes, page: { currentPage: 0, hasNextPage: false } });
const serve = (v2: () => Response = () => page(V2)) =>
  mockFetch((url) => (url.includes("/api/v2/public/assets?") ? v2() : url.includes("/api/v1/token") ? page(V1) : json({}, 404)));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("xStocks listings", () => {
  it("reads where each share is listed, and keeps a foreign share under its own name, not a glued ticker", async () => {
    serve();
    const by = new Map((await fetchXStocks({ minIntervalMs: 0 })).map((s) => [s.symbol, s.stock]));
    expect(by.get("AI.FRx")).toMatchObject({ ticker: "AI.FR", underlyingIsin: "FR0000120073", listing: { country: "FR", mic: "XPAR" } });
    expect(by.get("TOYOTAx")).toMatchObject({ ticker: "TOYOTA.JP", listing: { country: "JP" } });
    expect(by.get("NVDAx")).toMatchObject({ ticker: "NVDA", listing: { country: "US", mic: "XNAS" }, halted: false });
    // No exchange given, but it trades around the clock as only US shares do; an old Backed token is told by its share's ISIN.
    expect(by.get("STx")).toMatchObject({ ticker: "ST", listing: { country: "US", mic: null } });
    expect(by.get("bNVDA")).toMatchObject({ ticker: "NVDA", listing: { country: "US" } });
    expect(by.get("bCSPX")).toMatchObject({ ticker: "CSPX.L", listing: { country: null } });
  });

  it("a token the issuer only takes back is halted", async () => {
    serve();
    expect((await fetchXStocks({ minIntervalMs: 0 })).find((s) => s.symbol === "KVUEx")?.stock.halted).toBe(true);
  });

  it("without v2 the tokens still come, their listing unknown", async () => {
    serve(() => json({}, 503));
    const { errors, onError } = errorCollector();
    const seeds = await fetchXStocks({ minIntervalMs: 0, onError });
    expect(seeds).toHaveLength(V1.length);
    expect(seeds.every((s) => s.stock.listing === undefined)).toBe(true);
    expect(errors).toEqual(["xstocks-listings: HTTP 503"]);
  });
});

describe("one share", () => {
  const token = (symbol: string, provider: StockProvider, ticker: string, more: Partial<StockInfo> = {}) => ({ symbol, stock: { provider, ticker, ...more } });

  it("is told by ISIN where both are known, by ticker otherwise", () => {
    const nvda = token("NVDAx", "xstocks", "NVDA", { underlyingIsin: "US67066G1040", listing: { country: "US", mic: "XNAS" } });
    expect(sameShare(nvda, token("bNVDA", "xstocks", "NVDA", { underlyingIsin: "US67066G1040" }))).toBe(true);
    expect(sameShare(nvda, token("NVDAon", "ondo", "NVDA"))).toBe(true);
    expect(sameShare(nvda, token("NVDAx", "xstocks", "NVDA", { underlyingIsin: "US0000000001" }))).toBe(false);
  });

  it("a foreign share stored before listings were read is still not the US company with its glued ticker", () => {
    const old = token("AI.FRx", "xstocks", "AIP");
    expect(sameShare(old, token("AIPon", "ondo", "AIP"))).toBe(false);
    expect(listingHold(old)).toMatch(/hours are not supported/);
  });

  it("holds back a foreign or unknown listing and nothing else", () => {
    const at = (country: string | null) => token("ABCx", "xstocks", "ABC", { listing: { country, mic: null } });
    expect(listingHold(at("FR"))).toMatch(/France/);
    expect(listingHold(at(null))).toMatch(/isn't known/);
    expect(listingHold(at("US"))).toBeNull();
    expect(listingHold(token("NVDAon", "ondo", "NVDA"))).toBeNull();
    expect(listingHold(token("NVDAx", "xstocks", "NVDA"))).toBeNull();
  });
});

describe("in the catalog", () => {
  let store: Store;
  let catalog: TokenCatalog;
  let decimals: (assets: readonly string[]) => Promise<Map<string, number>>;

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    decimals = async (assets) => new Map(assets.map((a) => [a, 18]));
    const chains = {
      enabled: (c: ChainKey) => c === "ethereum",
      get: () => ({ getDecimals: (a: readonly string[]) => decimals(a) }),
    } as unknown as ChainRegistry;
    catalog = new TokenCatalog(store, chains, new EventBus(store));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    serve();
  });

  const ondo = (n: number, symbol: string, ticker: string) => {
    store.upsertTokenSeed({ chain: "ethereum", address: addr(n), symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
    const stock = { provider: "ondo" as const, ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
    store.setTokenStock("ethereum", addr(n), stock);
  };
  const symbols = (n: number) => store.sameShare(store.getToken("ethereum", addr(n))!, "ethereum").map((t) => t.symbol);

  it("never offers Air Liquide for Arteris, though both read AIP", async () => {
    ondo(20, "AIPon", "AIP");
    ondo(21, "NVDAon", "NVDA");
    await catalog.syncStocks();
    expect(symbols(20)).toEqual(["AIPon"]);
    expect(symbols(21).sort()).toEqual(["NVDAon", "NVDAx", "bNVDA"]);
    expect(representationsOf(store, "AIP").map((g) => [g.underlying, g.representations.map((r) => r.symbol)])).toEqual([["AIP", ["AIPon"]]]);
    const basket = { id: "b", chain: "ethereum" as const, items: [{ token: addr(20), weightBps: 10_000 }] };
    expect(basketAlternatives(store, basket).items[0]?.suggestions).toEqual([]);
  });

  it("asks no US price feed for a foreign share", async () => {
    await catalog.syncStocks();
    const pyth = new PythReference({ apiKey: "test" });
    expect(pyth.supports(store.getToken("ethereum", addr(1))!)).toBe(false);
    expect(pyth.supports(store.getToken("ethereum", addr(3))!)).toBe(true);
  });

  it("takes decimals from the chain: corrects a stored one, leaves out a token whose decimals can't be read", async () => {
    store.upsertTokenSeed({
      chain: "ethereum",
      address: addr(5),
      symbol: "bNVDA",
      name: "x",
      decimals: 18,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    decimals = async () =>
      new Map([
        [addr(3), 18],
        [addr(5), 9],
      ]);
    await catalog.syncStocks();
    expect(store.getToken("ethereum", addr(5))?.decimals).toBe(9);
    expect(store.getToken("ethereum", addr(3))?.decimals).toBe(18);
    expect(store.getToken("ethereum", addr(1))).toBeNull();
  });

  it("a chain that doesn't answer changes nothing stored, and the sync is due again", async () => {
    await catalog.syncStocks();
    store.setKv("tokens.stocksSyncedAt", null);
    decimals = async () => Promise.reject(new Error("RPC down"));
    await catalog.syncStocks();
    expect(store.getToken("ethereum", addr(3))?.decimals).toBe(18);
    expect(store.getKv("tokens.stocksSyncedAt")).toBeNull();
  });

  it("a sync without v2 keeps the listing and name read before", async () => {
    await catalog.syncStocks();
    serve(() => json({}, 503));
    await catalog.syncStocks();
    expect(store.getToken("ethereum", addr(1))?.stock).toMatchObject({ ticker: "AI.FR", listing: { country: "FR" } });
  });
});
