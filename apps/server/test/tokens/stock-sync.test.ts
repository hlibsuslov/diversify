import { type ChainKey, sameShare, type StockInfo } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch } from "./mockFetch.ts";

// What one odd, cut, hostile or missing answer of an issuer's list may change in the catalog: nothing it already knows (ADR 0012).

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const HOUR = 3_600_000;
const OPEN = ["Issuance", "Redemption", "Bridge"];
type Node = ReturnType<typeof share>;
const share = (symbol: string, n: number, over: Record<string, unknown> = {}) => ({
  symbol,
  name: `${symbol} xStock`,
  isin: "CH1412858490",
  underlyingSymbol: symbol.replace(/x$/, ""),
  underlyingIsin: `US${String(n).padStart(10, "0")}`,
  allowedOperations: OPEN as unknown,
  isTradingHalted: false,
  deployments: [{ address: addr(n), network: "Ethereum" }],
  ...over,
});
const listing = (symbol: string, country = "US") => ({
  symbol,
  underlying: { exchange: { mic: "XNAS", country } },
  trading: { tradingHoursMode: "TwentyFourFive" },
});
const many = () => Array.from({ length: 60 }, (_, i) => share(`T${i}x`, 100 + i));

let store: Store;
let catalog: TokenCatalog;
let lists: { v1: Node[] | null; v2: unknown[]; ondo: unknown[] | null };
let calls: string[];
/** Addresses whose decimals the chain doesn't say. */
let mute: Set<string>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  store = new Store(openDb(":memory:"));
  const chains = {
    enabled: (c: ChainKey) => c === "ethereum",
    get: () => ({ getDecimals: async (a: readonly string[]) => new Map(a.filter((x) => !mute.has(x)).map((x) => [x, 18])) }),
  } as unknown as ChainRegistry;
  catalog = new TokenCatalog(store, chains, new EventBus(store));
  const v1 = many();
  lists = { v1, v2: v1.map((n) => listing(n.symbol)), ondo: [{ chainId: 1, address: addr(900), symbol: "NVDAon", name: "NVIDIA", decimals: 18 }] };
  calls = [];
  mute = new Set();
  const page = (nodes: unknown[] | null) => (nodes ? json({ nodes, page: { currentPage: 0, hasNextPage: false } }) : json({}, 503));
  mockFetch((url) => {
    calls.push(url);
    if (url.includes("/api/v1/token")) return page(lists.v1);
    if (url.includes("/api/v2/public/assets?")) return page(lists.v2);
    if (url.includes("ondo-global")) return lists.ondo ? json({ name: "o", tokens: lists.ondo }) : json({}, 503);
    return json([]);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const at = (n: number) => store.getToken("ethereum", addr(n));
const halted = () => store.stockTokens().filter((t) => t.stock!.halted).length;
const warnings = () =>
  (store.db.prepare("SELECT message FROM events WHERE level = 'warn' AND type LIKE 'tokens.%'").all() as { message: string }[]).map((r) => r.message);
const coin = (n: number, symbol: string, source = "test", verified = true) =>
  store.upsertTokenSeed({ chain: "ethereum", address: addr(n), symbol, name: symbol, decimals: 18, logoUrl: null, source, verified, tags: [] });

describe("what the issuer still does with a token", () => {
  it.each([["issuance", "redemption"], [" ISSUANCE "], ["Mint", "Burn"], [], "Issuance", null].map((v) => [v]))("%j halts nothing", async (ops) => {
    lists.v1 = many().map((n) => ({ ...n, allowedOperations: ops }));
    await catalog.syncStocks();
    expect([store.stockTokens().length, halted()]).toEqual([61, 0]);
  });

  it("a few tokens only taken back are halted, and stay so while the answer can't be read", async () => {
    lists.v1 = many().map((n, i) => (i < 6 ? { ...n, allowedOperations: ["redemption"] } : n));
    await catalog.syncStocks();
    expect(halted()).toBe(6);
    lists.v1 = many().map((n) => ({ ...n, allowedOperations: ["Mint"] }));
    await catalog.syncStocks();
    expect(halted()).toBe(6);
    lists.v1 = many();
    await catalog.syncStocks();
    expect(halted()).toBe(0);
  });

  it("a list that takes back everything at once is not believed, and says so; the issuer's own halt always is", async () => {
    await catalog.syncStocks();
    lists.v1 = many().map((n, i) => ({ ...n, allowedOperations: ["Redemption"], isTradingHalted: i === 0 }));
    await catalog.syncStocks();
    expect([halted(), at(100)?.stock?.halted]).toEqual([1, true]);
    expect(warnings().join()).toMatch(/59 tokens.*only taken back/);
  });
});

describe("what a list may not change", () => {
  it("another token's class or issuer", async () => {
    coin(1, "CAKE");
    await catalog.syncStocks();
    const cake = at(1);
    lists.v1 = [...many(), share("ZZx", 1, { isTradingHalted: true }), share("NVDAx", 900)];
    await catalog.syncStocks();
    expect(at(1)).toEqual(cake);
    expect(at(900)).toMatchObject({ symbol: "NVDAon", sources: ["ondo"], stock: { provider: "ondo" } });
    expect(warnings().join()).toMatch(/ZZx.*CAKE/);
  });

  it("a token another list already carried under the same name becomes the stock it is, ranked before its issuer's list was read or not", async () => {
    // Ranked alone used to keep it a coin: it was then bought without the halt, premium and market-hours checks of a stock. CoinGecko's
    // id says whose token it is, and the issuer's list can't write it (all 4,068 stock tokens it lists say so, read 2026-12-22).
    coin(100, "T0x", "jupiter");
    coin(101, "T1x");
    store.setTokenRanks([{ chain: "ethereum", address: addr(101), rank: 5, coingeckoId: "t-one-xstock" }]);
    await catalog.syncStocks();
    expect([at(100)?.assetClass, at(101)?.assetClass]).toEqual(["stock", "stock"]);
  });

  it("a ranked coin never becomes a stock, not even under its own symbol", async () => {
    coin(1, "CAKE");
    store.setTokenRanks([{ chain: "ethereum", address: addr(1), rank: 90, coingeckoId: "pancakeswap-token" }]);
    const cake = at(1);
    lists.v1 = [...many(), share("CAKE", 1, { isTradingHalted: true })];
    await catalog.syncStocks();
    expect(at(1)).toEqual(cake);
  });

  it("a new symbol for a share its issuer already has a token of waits for a second source", async () => {
    await catalog.syncStocks();
    lists.v1 = [...many(), share("T0newx", 700, { underlyingIsin: at(100)!.stock!.underlyingIsin })];
    await catalog.syncStocks();
    expect(at(700)).toBeNull();
    expect(warnings().join()).toMatch(new RegExp(`T0newx.*${addr(700)}`));
    coin(700, "T0newx", "uniswap");
    await catalog.syncStocks();
    expect(at(700)?.stock?.provider).toBe("xstocks");
  });

  it("a second address for a symbol on a chain waits for a second source, and is logged", async () => {
    await catalog.syncStocks();
    const two = { deployments: [100, 500].map((n) => ({ address: addr(n), network: "Ethereum" })) };
    lists.v1 = many().map((n, i) => (i === 0 ? { ...n, ...two } : n));
    await catalog.syncStocks();
    expect([at(100)?.assetClass, at(500)]).toEqual(["stock", null]);
    expect(warnings().join()).toMatch(new RegExp(`T0x.*${addr(500)}`));
    // Read from the chain by someone's import proves nothing; a curated list does.
    coin(500, "T0x", "onchain", false);
    await catalog.syncStocks();
    expect(at(500)).toMatchObject({ assetClass: "crypto", verified: false });
    coin(500, "T0x", "uniswap");
    await catalog.syncStocks();
    expect(at(500)?.stock).toMatchObject({ provider: "xstocks", ticker: "T0" });
  });

  it("each refused entry is told once, whichever lists were due", async () => {
    await catalog.syncStocks();
    const two = (i: number) => ({ deployments: [100 + i, 500 + i].map((n) => ({ address: addr(n), network: "Ethereum" })) });
    const doubled = (count: number) => many().map((n, i) => (i < count ? { ...n, ...two(i) } : n));
    const told = () => warnings().filter((w) => /not taken/.test(w));
    // An hour apart: the event log folds lines that repeat within 15 minutes, which would hide a second warning.
    const read = async (sources?: ("xstocks" | "ondo")[]) => {
      vi.setSystemTime(Date.now() + HOUR);
      await catalog.syncStocks(sources);
    };
    lists.v1 = doubled(1);
    await read();
    await read(["xstocks"]);
    await read(["ondo"]);
    await read(["xstocks", "ondo"]);
    expect(told()).toHaveLength(1);
    lists.v1 = doubled(2);
    await read(["xstocks"]);
    expect(told()).toHaveLength(2);
    expect(told()[1]).toMatch(/^1 entries .*T1x/);
    expect(told()[1]).not.toMatch(/T0x/);
  });

  it("two addresses for one symbol in the very first list: neither is taken on the list's word", async () => {
    lists.v1 = [...many(), share("DUPx", 600), share("DUPx", 601)];
    await catalog.syncStocks();
    expect([at(600), at(601), at(100)?.assetClass]).toEqual([null, null, "stock"]);
  });

  it("a known look-alike is never taken in", async () => {
    const fake = "0x0998a022abbd69f026ee0af5361f0888c21e5709";
    lists.v1 = [...many(), share("PAXGx", 1, { deployments: [{ address: fake, network: "Ethereum" }] })];
    await catalog.syncStocks();
    expect(store.getToken("ethereum", fake)).toBeNull();
  });
});

describe("an entry without all its fields", () => {
  const xstocks = () => calls.filter((u) => u.includes("/api/v1/token")).length;
  const hours = (n: number) => vi.setSystemTime(Date.now() + n * HOUR);

  it.each(["underlyingSymbol", "underlyingIsin", "isin"])("without %s keeps the share it is known by, and is read again after 6 hours", async (field) => {
    lists.ondo = [{ chainId: 1, address: addr(901), symbol: "T0on", name: "T0", decimals: 18 }];
    await catalog.refreshStocks(true);
    const known = at(100);
    hours(25);
    lists.v1 = many().map((n, i) => (i === 0 ? { ...n, [field]: null } : n));
    await catalog.refreshStocks();
    expect(at(100)?.stock).toEqual(known?.stock);
    expect(sameShare(at(100)!, at(901)!)).toBe(true);
    hours(6.1);
    await catalog.refreshStocks();
    expect(xstocks()).toBe(3);
  });

  it("isn't taken in as new until its share is known", async () => {
    lists.v1 = [...many(), share("NEWx", 700, { underlyingSymbol: null }), share("NEW2x", 701, { underlyingIsin: null })];
    await catalog.syncStocks();
    expect([at(700), at(701)]).toEqual([null, null]);
    lists.v1 = [...many(), share("NEWx", 700), share("NEW2x", 701)];
    await catalog.syncStocks();
    expect([at(700)?.stock?.ticker, at(701)?.stock?.ticker]).toEqual(["NEW", "NEW2"]);
  });

  it("without the halt lifts none, and is read again after 6 hours", async () => {
    lists.v1 = many().map((n, i) => (i === 0 ? { ...n, isTradingHalted: true } : n));
    await catalog.refreshStocks(true);
    hours(25);
    lists.v1 = many().map((n) => ({ ...n, isTradingHalted: undefined as unknown as boolean }));
    await catalog.refreshStocks();
    expect([halted(), at(100)?.stock?.halted]).toEqual([1, true]);
    hours(6.1);
    lists.v1 = many();
    await catalog.refreshStocks();
    expect([xstocks(), halted()]).toEqual([3, 0]);
  });

  it("whose decimals can't be read is tried again after 6 hours, not a day", async () => {
    mute.add(addr(100));
    await catalog.refreshStocks(true);
    expect(at(100)).toBeNull();
    mute.clear();
    hours(6.1);
    await catalog.refreshStocks();
    expect(at(100)?.assetClass).toBe("stock");
  });
});

describe("a list that is missing or cut", () => {
  it("only the source that failed is read again after 6 hours, and the others a day after their own answer", async () => {
    const xstocks = () => calls.filter((u) => u.includes("/api/v1/token")).length;
    const ondo = () => calls.filter((u) => u.includes("ondo-global")).length;
    const good = lists.v1;
    lists.v1 = null;
    await catalog.refreshStocks(true);
    expect([xstocks(), ondo()]).toEqual([1, 1]);
    vi.setSystemTime(Date.now() + 5 * HOUR);
    await catalog.refreshStocks();
    expect(xstocks()).toBe(1);
    lists.v1 = good;
    vi.setSystemTime(Date.now() + 1.1 * HOUR);
    await catalog.refreshStocks();
    expect([xstocks(), ondo(), at(100)?.assetClass]).toEqual([2, 1, "stock"]);
    vi.setSystemTime(Date.now() + 18 * HOUR);
    await catalog.refreshStocks();
    expect([xstocks(), ondo()]).toEqual([2, 2]);
  });

  it("a cut list of exchanges renames and holds back nothing, on a new catalog too, and is read again", async () => {
    const irish = (n: Node, i: number) => (i < 40 ? { ...n, underlyingIsin: `IE${String(i).padStart(10, "0")}` } : n);
    lists.v1 = many().map(irish);
    const whole = lists.v2;
    const stocks = () => store.stockTokens().map((t): Pick<StockInfo, "ticker" | "listing"> => ({ ticker: t.stock!.ticker, listing: t.stock!.listing }));
    lists.v2 = whole.slice(50);
    await catalog.refreshStocks(true);
    expect(stocks().filter((s) => s.ticker.includes(".") || s.listing?.country === null)).toEqual([]);
    lists.v2 = whole;
    vi.setSystemTime(Date.now() + 6.1 * HOUR);
    await catalog.refreshStocks();
    const before = stocks();
    expect(before.filter((s) => s.listing?.country === "US").length).toBe(60);
    lists.v2 = whole.slice(50);
    await catalog.syncStocks();
    expect(stocks()).toEqual(before);
  });
});

describe("each list's health", () => {
  const hours = (n: number) => vi.setSystemTime(Date.now() + n * HOUR);
  const of = (id: string) => catalog.sources().find((s) => s.id === id)!;
  const read = async (n: number) => {
    hours(n);
    await catalog.refreshStocks();
    catalog.checkSources();
  };

  it("says when each was last read whole, what failed and when it is asked again; warns once when it is old, and once more only after it recovered", async () => {
    await catalog.refreshStocks(true);
    const good = new Date().toISOString();
    expect(of("xstocks")).toMatchObject({ kind: "catalog", state: "healthy", lastSuccessAt: good, consecutiveFailures: 0, lastError: null });
    const nodes = lists.v1;
    lists.v1 = null;
    await read(25);
    expect(of("xstocks")).toMatchObject({ state: "healthy", lastSuccessAt: good, consecutiveFailures: 1, lastError: expect.stringMatching(/xstocks.*503/) });
    expect(of("xstocks").openUntil).toBe(new Date(Date.now() + 6 * HOUR).toISOString());
    expect(warnings()).toEqual([]);
    for (let i = 0; i < 6; i++) await read(7);
    expect(of("xstocks").state).toBe("degraded");
    expect(of("ondo").state).toBe("healthy");
    expect(warnings().filter((w) => /xStocks/.test(w))).toHaveLength(1);
    lists.v1 = nodes;
    await read(7);
    expect(of("xstocks")).toMatchObject({ state: "healthy", consecutiveFailures: 0, lastError: null, openUntil: null });
    lists.v1 = null;
    for (let i = 0; i < 10; i++) await read(7);
    expect(warnings().filter((w) => /xStocks/.test(w))).toHaveLength(2);
  });

  it("is not whole when it lost more than a tenth of the issuer's tokens", async () => {
    await catalog.refreshStocks(true);
    lists.v1 = many().slice(10);
    await read(25);
    expect(of("xstocks")).toMatchObject({ consecutiveFailures: 1, lastError: expect.stringMatching(/only 50 of 60/) });
    await read(25);
    expect(at(100)?.stock?.unlistedSince).toBeUndefined();
  });
});

describe("an issuer that retired more than a tenth of its tokens", () => {
  const xstocks = () => calls.filter((u) => u.includes("/api/v1/token")).length;
  const of = (id: string) => catalog.sources().find((s) => s.id === id)!;
  const gone = () => store.stockTokens().filter((t) => t.stock!.unlistedSince).length;
  const list = (nodes: Node[]) => {
    lists.v1 = nodes;
    lists.v2 = nodes.map((n) => listing(n.symbol));
  };
  /** The hourly timer. */
  const run = async (hours: number) => {
    for (let i = 0; i < hours; i++) {
      vi.setSystemTime(Date.now() + HOUR);
      await catalog.refreshStocks();
    }
  };

  it("three lists a day apart that agree are believed; until then it is read once a day, restarts included", async () => {
    await catalog.refreshStocks(true);
    list(many().slice(10));
    await run(25);
    expect([xstocks(), of("xstocks").consecutiveFailures, gone()]).toEqual([2, 1, 0]);
    expect(Date.parse(of("xstocks").openUntil!) - Date.now()).toBeGreaterThan(22 * HOUR);
    await catalog.refreshStocks(true);
    await run(20);
    expect(xstocks()).toBe(2);
    await run(6);
    expect([xstocks(), gone()]).toEqual([3, 0]);
    await run(26);
    expect(xstocks()).toBe(4);
    expect(of("xstocks")).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
    expect(gone()).toBe(10);
    // And it stays believed: one read a day, whole.
    await run(50);
    expect(xstocks()).toBe(6);
    expect(of("xstocks").consecutiveFailures).toBe(0);
    expect(warnings().filter((w) => /Not on the issuer's list/.test(w))).toHaveLength(1);
  });

  it("a catalog that already holds that many retired tokens frees itself too", async () => {
    await catalog.syncStocks();
    // As a version before kept it: the tokens and the time, nothing about what a list lacked.
    store.db.prepare("DELETE FROM settings WHERE key LIKE 'tokens.%'").run();
    list(many().slice(20));
    await catalog.refreshStocks(true);
    await run(52);
    expect(of("xstocks")).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
    expect(gone()).toBe(20);
  });

  it("lists that lack different tokens, and lists asked for in a row, are not believed", async () => {
    await catalog.refreshStocks(true);
    list(many().slice(10));
    for (let i = 0; i < 4; i++) await catalog.syncStocks();
    expect([of("xstocks").lastError, gone()]).toEqual([expect.stringMatching(/only 50 of 60/), 0]);
    for (const from of [10, 20, 30, 40]) {
      list(many().filter((_, i) => i < from || i >= from + 10));
      await run(25);
      expect([of("xstocks").lastError, gone()]).toEqual([expect.stringMatching(/only 50 of 60/), 0]);
    }
  });
});

describe("a token its issuer changed", () => {
  const next = async (nodes: Node[], hours = 25) => {
    vi.setSystemTime(Date.now() + hours * HOUR);
    lists.v1 = nodes;
    lists.v2 = nodes.map((n) => listing(n.symbol));
    await catalog.syncStocks();
  };

  it("renamed at the same address: the new symbol and name are taken, from its own issuer only", async () => {
    coin(103, "T3x", "jupiter");
    await catalog.syncStocks();
    await next([share("T0rx", 100, { name: "Renamed" }), ...many().slice(1)]);
    expect(at(100)).toMatchObject({ symbol: "T0rx", name: "Renamed" });
    // Another token's name is not taken: two tokens would read as one.
    await next([share("T1x", 100), ...many().slice(1)]);
    expect(at(100)?.symbol).toBe("T0rx");
  });

  it("gone from two whole lists: marked, and told once; back on the list it is unmarked", async () => {
    await catalog.syncStocks();
    await next(many().slice(1));
    expect(at(100)?.stock?.unlistedSince).toBeUndefined();
    await next(many().slice(1), 0.1); // the same list read again at once is not a second answer
    expect(at(100)?.stock?.unlistedSince).toBeUndefined();
    await next(many().slice(1));
    expect(at(100)?.stock).toMatchObject({ unlistedSince: expect.stringMatching(/^2026-12-23T11:00/), halted: false });
    await next(many().slice(1));
    expect(warnings().filter((w) => /T0x on Ethereum/.test(w))).toHaveLength(1);
    await next(many());
    expect(at(100)?.stock?.unlistedSince).toBeUndefined();
  });

  it("moved to another address: the new one is not taken, and the notice names it", async () => {
    await catalog.syncStocks();
    const moved = [share("T0x", 700, { underlyingIsin: at(100)!.stock!.underlyingIsin }), ...many().slice(1)];
    for (let i = 0; i < 3; i++) await next(moved);
    expect(at(700)).toBeNull();
    expect(at(100)?.stock).toMatchObject({ movedTo: addr(700) });
    expect(warnings().filter((w) => new RegExp(`T0x on Ethereum.*${addr(700)}`).test(w))).toHaveLength(1);
    expect(warnings().filter((w) => /entries of the issuers' lists/.test(w))).toHaveLength(1);
  });
});
