import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Strategy, type StrategyReadiness, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { creditConversion } from "../src/engine/conversion.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";

/**
 * Issue #48, phase 1 on the simulator: a pot in one stablecoin, a tokenized stock whose only pool reachable from it is thin, and a venue
 * that quotes the stock deep against another stablecoin (Solana: USDT pot, JupiterZ quotes xStocks against USDC only). The buy goes
 * through the hub: the pot's money is converted, kept for the stock, and the stock is bought from it in one leg.
 */

const HUB = "0x00000000000000000000000000000000000000c9"; // mUSDC
const STOCK = "0x00000000000000000000000000000000000000ca"; // mVx, a $419 share
MOCK_TOKENS.push({ address: HUB, symbol: "mUSDC", name: "Mock USDC", decimals: 6, priceUsd: 1 });
MOCK_TOKENS.push({ address: STOCK, symbol: "mVx", name: "Mock Visa xStock", decimals: 8, priceUsd: 419.55 });
const mUSD = MOCK_TOKENS[0]!.address;
const E18 = 10n ** 18n;
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const coin = (n: number) => BigInt(Math.round((n / MOCK_NATIVE_PRICE_USD) * 1e18));

let app: App;
let server: FastifyInstance;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-usdc-leg-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: "correct horse battery staple" } })).statusCode).toBe(200);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const other of app.store.listStrategies()) app.store.setStrategyEnabled(other.id, false);
  // A hold an earlier test left on the stock (a refused buy) must not decide this one.
  app.executor.health.recordSuccess("mock", STOCK);
  const mock = app.chains.mock;
  mock.stockHubAsset = HUB;
  mock.pairDepthUsd.clear();
  // The stock's own pools are thin ($700, like Vx's on Solana); the venue quotes it deep against the hub only.
  mock.pairDepthUsd.set(`${mUSD}>${STOCK}`, 700);
  mock.pairDepthUsd.set(`${HUB}>${STOCK}`, 50_000_000);
  vi.spyOn(mock, "estimateSwapFee").mockResolvedValue(coin(0.002));
  vi.spyOn(mock, "estimateApprovalFee").mockResolvedValue(coin(0.0004));
});
afterEach(() => {
  vi.restoreAllMocks();
  app.chains.mock.venueDepthUsd = null;
  app.chains.mock.venueAdvantageBps = 0;
  app.chains.mock.stockHubAsset = null;
  app.chains.mock.pairDepthUsd.clear();
});

async function wallet(): Promise<Wallet> {
  const res = await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "generate", chain: "mock", label: `W${++seq}` } });
  expect(res.statusCode, res.body).toBe(200);
  const w = res.json() as Wallet;
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  await app.monitor.tick("mock");
  return w;
}

const COLD = "0x00000000000000000000000000000000000c01d0";

async function strategy(w: Wallet, extra: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await server.inject({
    method: "POST",
    url: "/api/baskets",
    payload: { name: `B${++seq}`, chain: "mock", items: [{ token: STOCK, weightBps: 10_000 }] },
  });
  expect(basket.statusCode, basket.body).toBe(200);
  app.store.setTokenStock("mock", STOCK, {
    provider: "xstocks",
    ticker: "V",
    isin: null,
    halted: false,
    multiplier: 1,
    referencePriceUsd: null,
    referenceAt: null,
  });
  const res = await server.inject({
    method: "POST",
    url: "/api/strategies",
    payload: {
      name: `NEW ${seq}`,
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.json().id },
      executionMode: "instant",
      pricingPolicy: "ANY_TIME_DEX",
      stockRules: { tradingHours: "any", maxPremiumPct: null, closedMarket: "wait" },
      maxPriceImpactBps: 300,
      ...extra,
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Strategy;
}

async function deposit(w: Wallet, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return fresh(before);
}

function fresh(before: Set<string>): ExecutionRow[] {
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!);
}
const ids = () => new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
const buysOf = (s: Strategy) =>
  app.store
    .listExecutions({ kind: "auto_buy", limit: 1000, offset: 0 })
    .items.filter((e) => e.strategyId === s.id)
    .map((e) => app.store.getExecution(e.id)!);
const keptFor = (s: Strategy, asset: string) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.asset === asset && c.reservedFor === STOCK)
    .reduce((sum, c) => sum + BigInt(c.amount), 0n);

describe("a stock buy through the hub asset (USDC leg)", () => {
  it("converts the pot's stablecoin, keeps what it received for the stock, and buys the stock from it in one leg", async () => {
    const w = await wallet();
    const s = await strategy(w);
    const [leg] = await deposit(w, usd(50));
    expect(leg).toMatchObject({ assetIn: mUSD, assetOut: STOCK });

    // The direct route moves the $700 pool ~7% (over the 3% limit); through the hub it pays in full: this buy becomes the conversion.
    const conversion = await app.executor.drive(leg!.id);
    expect(conversion).toMatchObject({ status: "confirmed", assetIn: mUSD, assetOut: HUB, delivery: "none" });
    expect(conversion.params).toMatchObject({ convertFor: STOCK, legToken: STOCK });
    expect(conversion.route).toMatch(/mUSD → mUSDC .*; then mUSDC → mVx/);
    const received = BigInt(conversion.actualOut!);
    expect(keptFor(s, HUB)).toBe(received);
    // Readiness says how the stock is bought next: from the hub asset a conversion kept for it.
    const readiness = (await server.inject({ method: "GET", url: `/api/strategies/${s.id}/readiness` })).json() as StrategyReadiness;
    expect(readiness.assets.find((a) => a.token === STOCK)).toMatchObject({ route: "via_hub" });

    // The next batch buys the stock from what was kept, in one leg, and nothing is converted again.
    const before = ids();
    await app.scheduler.tick();
    const [stockBuy] = fresh(before);
    expect(stockBuy).toMatchObject({ assetIn: HUB, assetOut: STOCK, amountIn: received.toString() });
    expect(await app.executor.drive(stockBuy!.id)).toMatchObject({ status: "confirmed", assetOut: STOCK });
    expect(app.store.openCredits(s.id)).toEqual([]);

    // Every unit is accounted for: the stablecoin spent by the conversion, the hub asset it bought spent on the stock.
    const books = reconcileStrategy(app.store, s.id)!;
    expect(books.balanced).toBe(true);
    expect(books.assets.find((a) => a.asset === HUB)).toMatchObject({ convertedIn: received.toString(), spent: received.toString(), unexplained: "0" });
    // The money is counted once: the conversion is no buy in the statistics or the daily caps.
    expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(Number(received) / 1e6, 2);
  });

  it("buys directly when the direct route pays about as much: no conversion for the tokens that work today", async () => {
    app.chains.mock.pairDepthUsd.set(`${mUSD}>${STOCK}`, 50_000_000);
    const w = await wallet();
    const s = await strategy(w);
    const [leg] = await deposit(w, usd(50));
    expect(await app.executor.drive(leg!.id)).toMatchObject({ status: "confirmed", assetIn: mUSD, assetOut: STOCK });
    expect(buysOf(s)).toHaveLength(1);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("a refused buy of the stock keeps what was converted for it, in the hub asset; the next run buys from there in one leg", async () => {
    const w = await wallet();
    const s = await strategy(w);
    const [leg] = await deposit(w, usd(50));
    const conversion = await app.executor.drive(leg!.id);
    const received = BigInt(conversion.actualOut!);

    // The venue dries up before the stock's buy: it is refused (impact) and its money stays kept for the stock, in the hub asset.
    app.chains.mock.pairDepthUsd.set(`${HUB}>${STOCK}`, 700);
    let before = ids();
    await app.scheduler.tick();
    const [refused] = fresh(before);
    expect(refused).toMatchObject({ assetIn: HUB, assetOut: STOCK });
    expect((await app.executor.drive(refused!.id)).status).not.toBe("confirmed");
    expect(keptFor(s, HUB)).toBe(received);
    expect(keptFor(s, mUSD)).toBe(0n);
    expect(reconcileStrategy(app.store, s.id)!.balanced).toBe(true);

    // Back: one buy from the hub asset, no second conversion.
    app.chains.mock.pairDepthUsd.set(`${HUB}>${STOCK}`, 50_000_000);
    app.executor.health.release("mock", [STOCK], new Set(["price_impact"]));
    before = ids();
    await app.scheduler.tick();
    const [again] = fresh(before);
    expect(again).toMatchObject({ assetIn: HUB, assetOut: STOCK, amountIn: received.toString() });
    expect(await app.executor.drive(again!.id)).toMatchObject({ status: "confirmed" });
    expect(buysOf(s).filter((e) => e.params.convertFor)).toHaveLength(1);
    expect(reconcileStrategy(app.store, s.id)!.balanced).toBe(true);
  });

  it("credits a conversion once, however often its confirmation is replayed (a restart)", async () => {
    const w = await wallet();
    const s = await strategy(w);
    const [leg] = await deposit(w, usd(50));
    const conversion = await app.executor.drive(leg!.id);
    expect(creditConversion(app.store, conversion, { simulated: false })).toBe(false);
    expect(app.store.openCredits(s.id).filter((c) => c.convertedFrom === conversion.id)).toHaveLength(1);
  });

  it("direct_or_forward (strategy NEW): the stock's buy from the hub goes through the venue, to the wallet, and is forwarded once", async () => {
    // The venue (JupiterZ) is left out of direct delivery and quotes the stock deep from the hub only; the pools are thin.
    const mock = app.chains.mock;
    mock.pairDepthUsd.set(`${HUB}>${STOCK}`, 700);
    mock.venueDepthUsd = 50_000_000;
    const venueQuote = mock.quote.bind(mock);
    vi.spyOn(mock, "quote").mockImplementation(async (req) => {
      // Like JupiterZ: market makers quote the stock against the hub asset only.
      if (req.assetIn !== HUB && req.assetOut === STOCK) {
        const saved = mock.venueDepthUsd;
        mock.venueDepthUsd = null;
        try {
          return await venueQuote(req);
        } finally {
          mock.venueDepthUsd = saved;
        }
      }
      return venueQuote(req);
    });
    const added = await server.inject({
      method: "POST",
      url: "/api/address-book",
      payload: { chain: "mock", address: COLD, label: "Cold", password: "correct horse battery staple" },
    });
    expect(added.statusCode, added.body).toBe(200);
    const w = await wallet();
    const s = await strategy(w, { destination: { mode: "forward", address: COLD, delivery: "direct_or_forward" } });
    const [leg] = await deposit(w, usd(50));
    const conversion = await app.executor.drive(leg!.id);
    expect(conversion).toMatchObject({ status: "confirmed", assetOut: HUB, delivery: "none" });
    expect(app.store.childExecutions([conversion.id])).toEqual([]); // the hub asset stays on the wallet
    const before = ids();
    await app.scheduler.tick();
    const [stockBuy] = fresh(before);
    const bought = await app.executor.drive(stockBuy!.id);
    expect(bought).toMatchObject({ status: "confirmed", assetIn: HUB, assetOut: STOCK, delivery: "forward", dex: "mock-venue" });
    const [forward, ...more] = app.store.childExecutions([bought.id]);
    expect(more).toEqual([]);
    expect(forward).toMatchObject({ kind: "forward", toAddress: COLD, amountIn: bought.actualOut });
    expect(reconcileStrategy(app.store, s.id)!.balanced).toBe(true);
  });

  it("a conversion whose preparation failed is decided anew on its retry: here the direct route pays again, so the stock is bought", async () => {
    const w = await wallet();
    await strategy(w);
    const [leg] = await deposit(w, usd(50));
    // As a first attempt left it: turned into the conversion, nothing sent.
    app.store.updateExecution(leg!.id, { assetOut: HUB, attempts: 1 });
    app.store.db.prepare("UPDATE executions SET params = json_set(params, '$.convertFor', ?, '$.legToken', ?) WHERE id = ?").run(STOCK, STOCK, leg!.id);
    app.chains.mock.pairDepthUsd.set(`${mUSD}>${STOCK}`, 50_000_000);
    const done = await app.executor.drive(leg!.id);
    expect(done).toMatchObject({ status: "confirmed", assetIn: mUSD, assetOut: STOCK });
    expect(done.params.convertFor).toBeUndefined();
  });

  it("a conversion tried again still goes through the hub when that is what pays, once", async () => {
    const w = await wallet();
    await strategy(w);
    const [leg] = await deposit(w, usd(50));
    app.store.updateExecution(leg!.id, { attempts: 2 });
    const quote = vi.spyOn(app.chains.mock, "quote");
    const done = await app.executor.drive(leg!.id);
    expect(done).toMatchObject({ status: "confirmed", assetOut: HUB });
    expect(quote.mock.calls.length).toBeLessThan(10);
  });

  it("never converts when the chain has no hub for stocks", async () => {
    app.chains.mock.stockHubAsset = null;
    const w = await wallet();
    await strategy(w);
    const [leg] = await deposit(w, usd(50));
    const done = await app.executor.drive(leg!.id);
    expect(done.assetOut).toBe(STOCK);
    expect(done.params.convertFor).toBeUndefined();
  });
});

describe("delivery and venues for stocks (issue #48, phase 3)", () => {
  const book = async () => {
    const res = await server.inject({
      method: "POST",
      url: "/api/address-book",
      payload: { chain: "mock", address: COLD, label: "Cold", password: "correct horse battery staple" },
    });
    expect([200, 409]).toContain(res.statusCode);
  };

  it("a refused pinned route lets the venue fill the stock without the owner's margin: the alternative is no buy", async () => {
    const mock = app.chains.mock;
    mock.stockHubAsset = null;
    // The pool moves ~3.4% (over the 3% limit); the venue pays ~2% more, below a 50% margin it would otherwise need.
    mock.pairDepthUsd.set(`${mUSD}>${STOCK}`, 1_450);
    mock.venueDepthUsd = 3_000;
    mock.venueAdvantageBps = 5_000;
    const w = await wallet();
    await strategy(w);
    const [leg] = await deposit(w, usd(50));
    expect(await app.executor.drive(leg!.id)).toMatchObject({ status: "confirmed", dex: "mock-venue", assetOut: STOCK });
  });

  it("direct_or_defer: when only the venue fills the stock, the refusal says what would buy it, and holds back only such strategies", async () => {
    const mock = app.chains.mock;
    mock.stockHubAsset = null;
    mock.venueDepthUsd = 50_000_000;
    await book();
    const w = await wallet();
    const s = await strategy(w, { destination: { mode: "forward", address: COLD, delivery: "direct_or_defer" } });
    const [leg] = await deposit(w, usd(50));
    const done = await app.executor.drive(leg!.id);
    expect(done.status).not.toBe("confirmed");
    expect(done.error).toMatch(/switch its delivery to "direct, else forward"/);
    expect(app.store.getAssetStatus("mock", STOCK)).toMatchObject({ reasonCode: "venue_only" });
    // Its money stays kept for the stock, and the strategy says why its stock waits.
    expect(keptFor(s, mUSD)).toBeGreaterThan(0n);
    const view = (await server.inject({ method: "GET", url: `/api/strategies/${s.id}` })).json() as Strategy;
    expect(view.state.stockWaits).toMatchObject([{ code: "venue_only" }]);
    // A strategy that forwards is not held back by it.
    const other = await strategy(await wallet(), { destination: { mode: "forward", address: COLD, delivery: "direct_or_forward" } });
    expect(app.executor.health.blockedFor("mock", STOCK, app.store.getStrategy(other.id))).toBeNull();
    expect(app.executor.health.blockedFor("mock", STOCK, app.store.getStrategy(s.id))).not.toBeNull();
  });
});
