import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BasketInput, type ChainKey, marketFigures, type StockInfo, StrategyInput } from "@diversify/shared";
import { analytics } from "../../src/api/routes-analytics.ts";
import { createApp, type App } from "../../src/app.ts";
import type { SwapQuote } from "../../src/chains/types.ts";
import { loadConfig } from "../../src/config.ts";
import { closeDb, openDb } from "../../src/db/db.ts";
import { PriceDaysStore } from "../../src/db/price-days-store.ts";
import { checkQuote } from "../../src/engine/buy-checks.ts";
import { portfolio } from "../../src/engine/portfolio.ts";
import { MARKET_BUDGET, MarketDataService } from "../../src/market/service.ts";
import { json, mockFetch, requestedUrls } from "../tokens/mockFetch.ts";

// 2026-12-23: a position of $0.82 in TSLAB was shown as $5,663.67. DexScreener's batch answer gave one pair, a pool of 0.0000006 TSLAB
// against 29,999 "DDD", at $2,725,687.54. Its recorded answers (dexscreener-tslab.json) go through the whole path here.

interface Pair {
  pairAddress: string;
  priceUsd: string;
  baseToken: { address: string };
  liquidity?: { base?: number; quote?: number; usd?: number };
}
const recorded = JSON.parse(readFileSync(new URL("./dexscreener-tslab.json", import.meta.url), "utf8")) as { batch: Pair[]; pools: Pair[] };
const TSLAB = "0x5b1910eaad6450e50f816082aa078c41f10c292f";
const BAD_POOL = "0x06b28b172d61618b3addb23af77c80ed78b7d54780a86fd843caed1a499c9dd2";
const USDT = "0x55d398326f99059ff775485246999027b3197955";
const ACQUIRED = "2077886290812887";
const T0 = Date.parse("2026-12-23T20:00:00Z");
const MIN = 60_000;

let dir: string;
let app: App;
let sid: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-tslab-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc,solana", DIVERSIFY_AUTH: "none" }));
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  seed("bsc", USDT, "USDT");
  seed("bsc", TSLAB, "TSLAB", { provider: "bstocks", multiplier: 1 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function seed(chain: ChainKey, address: string, symbol: string, stock?: Partial<StockInfo>) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (stock)
    app.store.setTokenStock(chain, address, { ticker: symbol.slice(0, -1), halted: false, referencePriceUsd: null, referenceAt: null, ...stock } as StockInfo);
}
const sharePrice = (priceUsd: number, address = TSLAB, chain: ChainKey = "bsc") =>
  app.store.setShareQuote([{ chain, address }], {
    priceUsd,
    marketCapUsd: null,
    volume24hUsd: null,
    change24hPct: null,
    scope: "asset",
    source: "xstocks",
    asOf: new Date().toISOString(),
  });
function buy() {
  app.store.insertWallet({ id: "w1", chain: "bsc", address: `0x${"9".repeat(40)}`, label: "w", role: "deposit", secret: null });
  const basketId = app.store.saveBasket(null, BasketInput.parse({ name: "MOVERS", chain: "bsc", items: [{ token: TSLAB, weightBps: 10_000 }] })).id;
  const strategy = StrategyInput.parse({ name: "MOVERS1", walletId: "w1", percentBps: 10_000, allocation: { mode: "basket", basketId } });
  sid = app.store.saveStrategy(null, "bsc", strategy).id;
  app.store.db
    .prepare(
      `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, asset_in, asset_out, amount_in, actual_out, usd_value, params, created_at, updated_at)
       VALUES ('e1', 'auto_buy', 'live', 'confirmed', 'bsc', 'w1', ?, ?, ?, '1', ?, 0.82801152, '{}', '2026-12-21T12:00:00.000Z', '2026-12-21T12:00:00.000Z')`,
    )
    .run(sid, USDT, TSLAB, ACQUIRED);
}
/** The recorded DexScreener; `pools` its list of the token's pools, `llama` DefiLlama's price. */
const live = ({ batch = recorded.batch, pools = recorded.pools as unknown[] | number, llama = null as number | null } = {}) =>
  mockFetch((url) => {
    if (url.includes("/tokens/v1/")) return json(batch);
    if (url.includes("/token-pairs/v1/")) return typeof pools === "number" ? json({}, pools) : json(pools);
    if (url.includes("coins.llama.fi"))
      return json({ coins: llama === null ? {} : { [`bsc:${TSLAB}`]: { price: llama, timestamp: Math.floor(Date.now() / 1000) - 60, confidence: 0.99 } } });
    return json({}, 503);
  });
const market = () => app.store.getToken("bsc", TSLAB)!.market!;
const refresh = () => app.catalog.refreshMarket("bsc", [TSLAB], { background: true });
const myStrategy = () => analytics(app, "all", true).strategies.find((s) => s.strategyId === sid)!;
const quoteOf = (expectedOut: bigint, over: Partial<SwapQuote> = {}) =>
  ({
    dex: "pancake-v3",
    assetIn: USDT,
    assetOut: TSLAB,
    amountIn: 100n * 10n ** 18n,
    expectedOut,
    minOut: expectedOut,
    priceImpactBps: 1,
    liquidityUsd: null,
    ...over,
  }) as unknown as SwapQuote;
const check = (quote: SwapQuote) => checkQuote(app, { chain: "bsc", quote, usdIn: 100, token: null, strategy: null, maxImpactBps: 300, minLiquidityUsd: null });

describe("TSLAB at $2,725,687", () => {
  it("the recorded pair is the one that did it", () => {
    expect(recorded.batch).toHaveLength(1);
    expect(recorded.batch[0]).toMatchObject({ pairAddress: BAD_POOL, priceUsd: "2725687.54", liquidity: { usd: 29_973.5 } });
    expect((Number(ACQUIRED) / 1e18) * 2_725_687.54).toBeCloseTo(5_663.67, 2);
  });

  it("the token's honest pools give the price, the liquidity and the link", async () => {
    sharePrice(393.15);
    live();
    await refresh();
    expect(market().priceUsd).toBeGreaterThan(390);
    expect(market().priceUsd).toBeLessThan(396);
    expect(market()).toMatchObject({ priceCheck: { status: "confirmed", by: ["share"] } });
    expect(market().liquidityUsd).toBeGreaterThan(2_000_000);
    expect(market().topPairUrl).not.toContain(BAD_POOL);
    // What is sorted and shown follows.
    expect(marketFigures(app.store.getToken("bsc", TSLAB)!).price.value).toBe(393.15);
  });

  it("the holding, its weight, the profit, the chart's day and the totals are of $0.82, in the analytics and in the portfolio", async () => {
    sharePrice(393.15);
    buy();
    live();
    await refresh();
    const s = myStrategy();
    expect(s.currentValueUsd).toBeCloseTo(0.818, 2);
    expect(Math.abs(s.pnlPct!)).toBeLessThan(3);
    expect(s.holdings[0]).toMatchObject({ symbol: "TSLAB", priceBasis: "market", weightBps: 10_000 });
    const p = portfolio(app, { mode: "live" });
    expect(p.positions[0]!.valueUsd).toBeCloseTo(0.818, 2);
    expect(Math.max(...p.series.map((x) => x.valueUsd))).toBeLessThan(1);
    await new MarketDataService({ store: app.store, bus: app.bus, chainEnabled: () => true }).tick();
    const day = new PriceDaysStore(app.store).days({ chain: "bsc", address: TSLAB }).get("2026-12-23")!;
    expect(day).toBeGreaterThan(390);
    expect(day).toBeLessThan(396);
  });

  it("with only the bad pool known the share's price values the holding, and says so; no limit counts on it", async () => {
    sharePrice(393.15);
    buy();
    live({ pools: recorded.batch });
    await refresh();
    expect(market()).toMatchObject({ priceUsd: null, liquidityUsd: null, volume24hUsd: null, priceCheck: { status: "unproven", seenUsd: 2_725_687.54 } });
    expect(myStrategy().holdings[0]).toMatchObject({ priceBasis: "share" });
    expect(myStrategy().currentValueUsd).toBeCloseTo(0.817, 2);
    expect(portfolio(app, { mode: "live" }).assets[0]).toMatchObject({ stale: false, indirect: true });
    expect(await app.prices.limitValueUsd("bsc", TSLAB, 10n ** 18n)).toBeNull();
    expect(await app.prices.amountForUsd("bsc", TSLAB, 10)).toBeNull();
    expect(new PriceDaysStore(app.store).days({ chain: "bsc", address: TSLAB }).size).toBe(0);
  });

  it("what the next batch buys is worked out from the same value, or from what was paid when there is none", async () => {
    buy();
    const strategy = app.store.getStrategy(sid)!;
    live({ pools: recorded.batch });
    expect((await app.scheduler.holdingsUsd(strategy)).get(TSLAB)).toBeCloseTo(0.828, 3);
    sharePrice(500);
    expect((await app.scheduler.holdingsUsd(strategy)).get(TSLAB)).toBeCloseTo(1.039, 3);
  });

  it("a token asked for by its address says which price is which", async () => {
    sharePrice(393.15);
    live({ pools: recorded.batch });
    await refresh();
    const t = app.store.getToken("bsc", TSLAB)!;
    expect(app.catalog.pricing(t)).toEqual({ valueUsd: 393.15, basis: "share", buyUsd: null, sellUsd: null, sizeUsd: null, quotedAt: null });
    app.store.setKv(`tradability:bsc:${TSLAB}`, {
      checkedAt: new Date(T0).toISOString(),
      sizes: [
        {
          usd: 10,
          amountIn: "10000000000000000000",
          status: "TRADABLE",
          roundTripCostPct: 0.6,
          buy: { executable: true, amountOut: "25400000000000000" },
          sell: { executable: true, amountOut: "9940000000000000000" },
        },
      ],
    });
    const p = app.catalog.pricing(t);
    expect(p.buyUsd).toBeCloseTo(393.7, 1);
    expect(p.sellUsd).toBeCloseTo(391.3, 1);
    expect(p).toMatchObject({ valueUsd: 393.15, sizeUsd: 10, quotedAt: new Date(T0).toISOString() });
  });

  it("with no source at all there is no value and no profit, never a wrong one", async () => {
    buy();
    live({ pools: recorded.batch });
    const s = myStrategy();
    expect(s).toMatchObject({ currentValueUsd: null, pnlUsd: null, pnlPct: null });
    expect(s.holdings[0]).toMatchObject({ valueUsd: null, priceBasis: null });
  });
});

describe("sources that fail", () => {
  it("a pool list that can't be read leaves the last believed price, which ages, and the token stays due", async () => {
    sharePrice(393.15);
    live();
    await refresh();
    const good = market();
    vi.setSystemTime(T0 + 16 * MIN);
    live({ pools: 500 });
    await refresh();
    expect(market()).toEqual(good);
    expect(await app.prices.limitValueUsd("bsc", TSLAB, 10n ** 18n)).toBeNull();
    expect(app.prices.storedPrice("bsc", TSLAB)).toMatchObject({ usd: good.priceUsd, old: false, basis: "market" });
  });

  it("DefiLlama down is no reason to doubt deep pools, and none to believe the bad one", async () => {
    mockFetch((url) => (url.includes("/tokens/v1/") ? json(recorded.batch) : url.includes("token-pairs") ? json(recorded.pools) : json({}, 503)));
    await refresh();
    expect(market()).toMatchObject({ priceCheck: { status: "pool_only", by: [] } });
    expect(market().priceUsd).toBeGreaterThan(390);
    expect(market().priceUsd).toBeLessThan(396);
  });

  it("a price that stops being believed is kept as the last one, marked old", async () => {
    live({ llama: 393 });
    await refresh();
    const good = market();
    expect(good.priceCheck).toMatchObject({ status: "confirmed", by: ["defillama"] });
    vi.setSystemTime(T0 + 25 * 60 * MIN);
    live({ pools: recorded.batch });
    await refresh();
    expect(market()).toMatchObject({ priceUsd: null, priceCheck: { status: "unproven", lastGood: { priceUsd: good.priceUsd, at: good.updatedAt } } });
    expect(app.prices.storedPrice("bsc", TSLAB)).toEqual({ usd: good.priceUsd, old: true, basis: "last" });
    // And it is still there after the next round.
    vi.setSystemTime(T0 + 26 * 60 * MIN);
    await refresh();
    expect(market().priceCheck!.lastGood).toEqual({ priceUsd: good.priceUsd, at: good.updatedAt });
  });

  it("a split the count wasn't read for yet is read, not taken for a false price", async () => {
    const NFLXX = "XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL";
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    seed("solana", NFLXX, "NFLXx", { provider: "xstocks", multiplier: null });
    sharePrice(64.6, NFLXX, "solana");
    const pairs = [
      {
        chainId: "solana",
        pairAddress: "p1",
        baseToken: { address: NFLXX, symbol: "NFLXx", name: "N" },
        quoteToken: { address: USDC },
        priceUsd: "641.44",
        priceNative: "641.44",
        liquidity: { base: 80, quote: 51_000, usd: 102_000 },
        volume: { h24: 10 },
      },
    ];
    mockFetch((url) => {
      if (url.includes("dexscreener")) return json(pairs);
      if (url.includes("/multiplier")) return json({ currentMultiplier: 10, newMultiplier: 0, activationDateTime: 0, reason: null });
      if (url.includes("coins.llama.fi")) return json({ coins: { [`solana:${NFLXX}`]: { price: 64.54, timestamp: T0 / 1000 - 60, confidence: 0.99 } } });
      return json({}, 503);
    });
    await app.catalog.refreshMarket("solana", [NFLXX], { background: true });
    // The first look had no count; it is asked for before anything is refused.
    await app.catalog.refreshMarket("solana", [NFLXX], { background: true });
    const t = app.store.getToken("solana", NFLXX)!;
    expect(t.stock?.multiplier).toBe(10);
    expect(t.market).toMatchObject({ priceUsd: 641.44, priceCheck: { status: "confirmed" } });
  });
});

describe("buys", () => {
  const FAIR = (100n * 10n ** 18n * 1000n) / 393_500n;

  it("a fair quote passes and one that pays half is refused, with the bad pool still listed first", async () => {
    sharePrice(393.15);
    live();
    expect(await check(quoteOf(FAIR))).toMatchObject({ ok: true });
    expect(await check(quoteOf(FAIR / 2n))).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("wait while the pools and the independent sources contradict each other, through every venue", async () => {
    sharePrice(393.15);
    const lying = recorded.pools
      .filter((p) => p.pairAddress !== BAD_POOL && Number(p.priceUsd) > 300)
      .map((p) => ({ ...p, priceUsd: String(Number(p.priceUsd) * 9) }));
    live({ batch: lying.slice(0, 1), pools: lying });
    for (const over of [{}, { venue: "kyberswap" }, { dex: "jupiter" }] as Partial<SwapQuote>[])
      expect(await check(quoteOf(FAIR, over))).toMatchObject({
        ok: false,
        code: "independent_price",
        hold: { scope: "asset", class: "market" },
        reason: expect.stringContaining("contradict"),
      });
    expect(market()).toMatchObject({ priceUsd: null, priceCheck: { status: "conflict" } });
    expect(app.prices.storedPrice("bsc", TSLAB)).toBeNull();
  });
});

describe("the budget for pool lists", () => {
  it("bounds a round; tokens left out are neither believed nor done, and come first in the next", async () => {
    const n = MARKET_BUDGET.pools + 5;
    const addresses = Array.from({ length: n }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    for (const a of addresses) seed("bsc", a, "FAKE");
    const of = (a: string) => ({ ...recorded.batch[0]!, baseToken: { ...recorded.batch[0]!.baseToken, address: a } });
    const fetchMock = mockFetch((url) => {
      const list = new URL(url).pathname.split("/").at(-1)!.split(",");
      return url.includes("dexscreener") ? json(list.map(of)) : json({ coins: {} });
    });
    const service = new MarketDataService({
      store: app.store,
      bus: app.bus,
      chainEnabled: () => true,
      refreshDex: (chain, list, onError, lists) => app.catalog.refreshMarket(chain, list, { background: true, onError, lists }),
    });
    const lists = () => requestedUrls(fetchMock).filter((u) => u.includes("/token-pairs/")).length;
    await service.tick();
    expect(lists()).toBe(MARKET_BUDGET.pools);
    await service.tick();
    expect(lists()).toBe(n + 2); // and TSLAB and USDT
    expect(addresses.every((a) => app.store.getToken("bsc", a)?.market?.priceUsd === null)).toBe(true);
  });
});

describe("migration v30", () => {
  it("takes the unchecked prices and the closes noted from them away, and nothing else", () => {
    const path = join(dir, "old.sqlite");
    const old = openDb(path);
    old.exec(
      "DROP TABLE price_witnesses; DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; ALTER TABLE bridge_ops DROP COLUMN arrival_erased; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 29",
    );
    const quote = {
      priceUsd: 393.15,
      marketCapUsd: 1e12,
      volume24hUsd: null,
      change24hPct: 1.5,
      scope: "asset",
      source: "xstocks",
      asOf: "2026-12-23T19:00:00.000Z",
    };
    const bad = {
      priceUsd: 2_725_687.54,
      liquidityUsd: 29_973.5,
      volume24hUsd: 0.01,
      fdvUsd: 1,
      marketCapUsd: 1,
      priceChange24hPct: 9,
      pairCreatedAt: null,
      topPairUrl: "x",
      updatedAt: "2026-12-23T19:00:00.000Z",
      poolsUsd: 2_100_000,
      poolCount: 9,
    };
    old
      .prepare(
        "INSERT INTO tokens (chain, address, symbol, name, decimals, sources, tags, verified, updated_at, asset_class, market, quote, price_usd, liquidity_usd, market_cap_usd, favorite) VALUES (?, ?, 'T', 'T', 18, '[]', '[]', 1, '', ?, ?, ?, 2725687.54, 29973.5, 1e12, 1)",
      )
      .run("bsc", TSLAB, "stock", JSON.stringify(bad), JSON.stringify(quote));
    old.prepare("INSERT INTO market_checks (chain, address, dex_at) VALUES ('bsc', ?, 5)").run(TSLAB);
    const day = old.prepare("INSERT INTO price_days (chain, address, day, price_usd, source) VALUES ('bsc', ?, ?, ?, ?)");
    day.run(TSLAB, "2026-12-22", 393.026, "defillama");
    day.run(TSLAB, "2026-12-23", 2_725_687.54, "own");
    old.prepare("INSERT INTO settings (key, value) VALUES ('mine', '1')").run();
    closeDb(old);

    const db = openDb(path);
    const t = db.prepare("SELECT * FROM tokens").get()!;
    expect(JSON.parse(String(t.market))).toMatchObject({
      priceUsd: null,
      liquidityUsd: null,
      volume24hUsd: null,
      topPairUrl: null,
      poolsUsd: 2_100_000,
      poolCount: 9,
    });
    expect(t).toMatchObject({ price_usd: 393.15, change24h: 1.5, liquidity_usd: null, market_cap_usd: 1e12, favorite: 1, quote: JSON.stringify(quote) });
    expect(db.prepare("SELECT dex_at FROM market_checks").get()).toEqual({ dex_at: 0 });
    expect(db.prepare("SELECT day, price_usd, source FROM price_days").all()).toEqual([{ day: "2026-12-22", price_usd: 393.026, source: "defillama" }]);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'mine'").get()).toEqual({ value: "1" });
    closeDb(db);
  });
});
