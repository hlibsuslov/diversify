import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Analytics,
  type AnalyticsDaily,
  CASH,
  type ChainKey,
  NATIVE,
  type Overview,
  type Portfolio,
  type PortfolioAssetHistory,
  StrategyInput,
  rollup,
  rollupBy,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { PriceDaysStore } from "../src/db/price-days-store.ts";
import { lastPriced } from "../src/market/shares.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
const NVDA_SOL = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const NVDA_BSC = "0xa9ee28c80f960b889dfbd1902055218cba016f75";
const ODD = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

let dir: string;
let app: App;
let server: FastifyInstance;
let seq = 0;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-portfolio-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,bsc,solana", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  for (const [id, chain, address] of [
    ["w_sol", "solana", "Wallet1111111111111111111111111111111111111"],
    ["w_bsc", "bsc", `0x${"9".repeat(40)}`],
  ] as const)
    app.store.insertWallet({ id, chain, address, label: id, role: "deposit", secret: null });
  for (const id of ["s1", "s2"])
    app.store.db
      .prepare("INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES (?, 'w_sol', 'solana', ?, 1, '{}', ?, ?)")
      .run(id, `Plan ${id}`, at(9), at(9));
  token("solana", WSOL, "SOL", 9, 200);
  token("solana", NVDA_SOL, "NVDAx", 8, 150, { provider: "xstocks", ticker: "NVDA" });
  token("bsc", NVDA_BSC, "NVDAon", 18, 150, { provider: "ondo", ticker: "NVDA" });
  token("solana", SOL_USDC, "USDC", 6, 1);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function token(chain: ChainKey, address: string, symbol: string, decimals: number, priceUsd: number, stock?: { provider: string; ticker: string }) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals, logoUrl: null, source: "test", verified: true, tags: [] });
  app.store.db
    .prepare("UPDATE tokens SET market = ?, stock = ?, asset_class = ? WHERE chain = ? AND address = ?")
    .run(
      JSON.stringify({ priceUsd, updatedAt: at(0) }),
      stock ? JSON.stringify({ ...stock, halted: false, multiplier: 1 }) : null,
      stock ? "stock" : "crypto",
      chain,
      address,
    );
}

function buy(over: {
  chain?: ChainKey;
  kind?: string;
  mode?: string;
  status?: string;
  strategy?: string | null;
  assetIn?: string;
  amountIn?: string;
  out: string;
  amount: string;
  usd: number | null;
  daysAgo?: number;
  params?: object;
  /** When it was planned and when it went through, instead of daysAgo. */
  planned?: string;
  confirmed?: string;
}) {
  const chain = over.chain ?? "solana";
  const when = over.planned ?? at(over.daysAgo ?? 3);
  app.store.db
    .prepare(
      `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, asset_in, asset_out, amount_in, actual_out, usd_value, fee_usd, params, created_at, updated_at, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.02, ?, ?, ?, ?)`,
    )
    .run(
      `e${++seq}`,
      over.kind ?? "auto_buy",
      over.mode ?? "live",
      over.status ?? "confirmed",
      chain,
      chain === "solana" ? "w_sol" : "w_bsc",
      over.strategy === undefined ? "s1" : over.strategy,
      over.assetIn ?? (chain === "solana" ? SOL_USDC : BSC_USDT),
      over.out,
      over.amountIn ?? "1000000",
      over.amount,
      over.usd,
      JSON.stringify(over.params ?? {}),
      when,
      over.confirmed ?? when,
      over.confirmed ?? null,
    );
}
async function get<T>(url: string): Promise<T> {
  const res = await server.inject({ method: "GET", url });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}

it("one share bought from two issuers on two chains is one asset, split by strategy and chain", async () => {
  buy({ out: NVDA_SOL, amount: "10000000", usd: 12 });
  buy({ chain: "bsc", out: NVDA_BSC, amount: "200000000000000000", usd: 28 });
  buy({ strategy: "s2", out: WSOL, amount: "50000000", usd: 9 });
  const p = await get<Portfolio>("/api/portfolio");
  expect(p.assets.map((a) => [a.id, a.kind, a.tokens.map((t) => t.symbol)])).toEqual([
    ["stock:NVDA", "stock", ["NVDAon", "NVDAx"]],
    [expect.stringContaining(WSOL), "crypto", ["SOL"]],
  ]);
  const byStrategy = rollupBy(p.positions, (x) => x.strategyId ?? "none");
  expect(byStrategy.map((g) => [g.key, Math.round(g.valueUsd), Math.round(g.pnlUsd)])).toEqual([
    ["s1", 45, 5],
    ["s2", 10, 1],
  ]);
  expect(p.strategies.map((s) => s.name)).toEqual(["Plan s1", "Plan s2"]);
  const one = await get<Portfolio>("/api/portfolio?strategyId=s2");
  expect(rollup(one.positions)).toMatchObject({ boughtUsd: 9, buys: 1 });
});

it("test trades are never added to real ones", async () => {
  buy({ mode: "paper", out: WSOL, amount: "50000000", usd: 10 });
  expect(await get<Portfolio>("/api/portfolio")).toMatchObject({ mode: "paper", buys: { live: 0, paper: 1 } });
  buy({ out: WSOL, amount: "25000000", usd: 5 });
  const real = await get<Portfolio>("/api/portfolio");
  expect(real).toMatchObject({ mode: "live", buys: { live: 1, paper: 1 } });
  expect(rollup(real.positions).boughtUsd).toBe(5);
  expect(rollup((await get<Portfolio>("/api/portfolio?mode=paper")).positions).boughtUsd).toBe(10);
});

/** Analytics looks at each strategy's basket and schedule, so here they need a real configuration. */
function configured() {
  const config = StrategyInput.parse({ name: "Plan", walletId: "w_sol", percentBps: 5_000, allocation: { mode: "basket", basketId: "gone" } });
  app.store.db.prepare("UPDATE strategies SET config = ?").run(JSON.stringify(config));
}

it("analytics gives the portfolio's own totals: a token without a price, a trade by hand and a sale included", async () => {
  configured();
  token("solana", ODD, "ODD", 6, 1);
  app.store.db.prepare("UPDATE tokens SET market = NULL WHERE address = ?").run(ODD);
  buy({ out: WSOL, amount: "100000000", usd: 16 });
  buy({ strategy: "s2", out: NVDA_SOL, amount: "10000000", usd: 12 });
  buy({ strategy: "s2", out: ODD, amount: "7000000", usd: 7 });
  buy({ strategy: null, kind: "manual_buy", out: WSOL, amount: "10000000", usd: 1 });
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "50000000", out: SOL_USDC, amount: "10000000", usd: 10, daysAgo: 1 });
  buy({ mode: "paper", out: WSOL, amount: "900000000", usd: 99 });
  const book = await get<Portfolio>("/api/portfolio");
  const sum = rollup(book.positions);
  for (const query of ["includePaper=true", "includePaper=false"]) {
    const a = await get<Analytics>(`/api/analytics?range=all&${query}`);
    expect(a.totals).toMatchObject({ mode: "live", stale: ["ODD"], skippedBuys: 0 });
    expect(a.totals.investedUsd).toBeCloseTo(sum.investedUsd, 8);
    expect(a.totals.currentValueUsd).toBeCloseTo(sum.valueUsd, 8);
    expect(a.totals.pnlUsd).toBeCloseTo(sum.pnlUsd, 8);
    const own = new Map(rollupBy(book.positions, (p) => p.strategyId ?? "none").map((g) => [g.key, g]));
    const [s1, s2] = ["s1", "s2"].map((id) => a.strategies.find((s) => s.strategyId === id)!);
    expect(s1!.pnlUsd).toBeCloseTo(own.get("s1")!.pnlUsd, 8);
    expect(s1!.holdings.reduce((n, h) => n + (h.valueUsd ?? 0), 0)).toBeCloseTo(own.get("s1")!.valueUsd, 8);
    // What it is worth is unknown, and stays unknown.
    expect(s2).toMatchObject({ mode: "live", currentValueUsd: null, pnlUsd: null });
  }
});

const strategyOf = (a: Analytics, id: string) => a.strategies.find((s) => s.strategyId === id)!;

it("kept stablecoins spent by hand leave the cash row and the weights", async () => {
  configured();
  buy({ out: WSOL, amount: "50000000", usd: 10 });
  buy({ out: SOL_USDC, amount: "20000000", usd: 20, params: { cash: 1 } });
  buy({ kind: "manual_buy", strategy: null, out: NVDA_SOL, amount: "10000000", amountIn: "15000000", usd: 15, daysAgo: 1 });
  const s1 = strategyOf(await get<Analytics>("/api/analytics?range=all"), "s1");
  expect(s1.currentValueUsd).toBeCloseTo(15, 8);
  expect(Object.fromEntries(s1.holdings.map((h) => [h.symbol, [h.valueUsd, h.weightBps]]))).toEqual({ SOL: [10, 6667], Cash: [5, 3333] });
});

it("a token that never had a price stops being unknown once all of it is sold", async () => {
  configured();
  token("solana", ODD, "ODD", 6, 1);
  app.store.db.prepare("UPDATE tokens SET market = NULL WHERE address = ?").run(ODD);
  buy({ out: WSOL, amount: "50000000", usd: 9 });
  buy({ out: ODD, amount: "7000000", usd: 7 });
  buy({ kind: "manual_buy", strategy: null, assetIn: ODD, amountIn: "7000000", out: SOL_USDC, amount: "8000000", usd: 8, daysAgo: 1 });
  const s1 = strategyOf(await get<Analytics>("/api/analytics?range=all"), "s1");
  expect(s1).toMatchObject({ currentValueUsd: 10, pnlUsd: 2 });
  expect(s1.holdings.find((h) => h.symbol === "ODD")).toMatchObject({ investedUsd: 0, valueUsd: 0, weightBps: 0 });
});

it("a buy whose cost nobody knows makes its strategy's value unknown, not zero", async () => {
  configured();
  buy({ out: WSOL, amount: "100000000", usd: null });
  const a = await get<Analytics>("/api/analytics?range=all");
  expect(strategyOf(a, "s1")).toMatchObject({ currentValueUsd: null, pnlUsd: null });
  expect(a.totals).toMatchObject({ skippedBuys: 1, currentValueUsd: null });
});

it("a sale is shared with what was held before a short range", async () => {
  configured();
  buy({ out: WSOL, amount: "1000000000", usd: 100, daysAgo: 40 });
  buy({ strategy: "s2", out: WSOL, amount: "100000000", usd: 10, daysAgo: 3 });
  buy({ kind: "manual_buy", strategy: null, assetIn: WSOL, amountIn: "550000000", out: SOL_USDC, amount: "55000000", usd: 55, daysAgo: 1 });
  const a = await get<Analytics>("/api/analytics?range=7d");
  // Half of the wallet's 1.1 SOL was sold at $100: 0.05 SOL of the $10 buy is left, worth $10.
  expect(strategyOf(a, "s2").currentValueUsd).toBeCloseTo(10, 8);
  expect(a.totals.pnlUsd).toBeCloseTo(5, 8);
  expect(strategyOf(a, "s1")).toMatchObject({ investedUsd: 0, holdings: [] });
});

it("a strategy with only test trades keeps its own mode and stays out of the real totals", async () => {
  configured();
  buy({ out: WSOL, amount: "50000000", usd: 5 });
  buy({ strategy: "s2", mode: "paper", out: WSOL, amount: "50000000", usd: 8 });
  const a = await get<Analytics>("/api/analytics?range=all&includePaper=true");
  expect(a.totals).toMatchObject({ mode: "live", investedUsd: 5 });
  expect(a.strategies.map((s) => [s.strategyId, s.mode, s.investedUsd])).toEqual([
    ["s1", "live", 5],
    ["s2", "paper", 8],
  ]);
});

it("only finished purchases count: no failed buys, fee coins or a conversion made for another buy", async () => {
  buy({ out: WSOL, amount: "50000000", usd: 10 });
  buy({ status: "failed", out: WSOL, amount: "50000000", usd: 10 });
  buy({ kind: "gas_topup", out: NATIVE, amount: "50000000", usd: 10 });
  buy({ out: SOL_USDC, amount: "9000000", usd: 9, params: { convertFor: "x" } });
  expect(rollup((await get<Portfolio>("/api/portfolio")).positions)).toMatchObject({ boughtUsd: 10, buys: 1 });
});

it("SOL bought as its wrapped token and converted into dollars is a sale", async () => {
  buy({ out: WSOL, amount: "100000000", usd: 16, daysAgo: 3 });
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "50000000", out: SOL_USDC, amount: "10000000", usd: 10, daysAgo: 1 });
  const p = await get<Portfolio>("/api/portfolio");
  expect(p.assets.map((a) => a.symbol)).toEqual(["SOL"]);
  expect(p.positions[0]).toMatchObject({ costUsd: 8, realizedUsd: 2, valueUsd: 10 });
});

it("the stablecoin share is one row at its dollar value", async () => {
  buy({ out: SOL_USDC, amount: "3000000", usd: 3, params: { cash: 1 } });
  app.store.db.prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES ('b1', 's1', ?, ?)").run(JSON.stringify({ cashKeptUsd: 2 }), at(1));
  const p = await get<Portfolio>("/api/portfolio");
  expect(p.assets).toMatchObject([{ id: CASH, kind: "cash", estimated: false, stale: false }]);
  expect(rollup(p.positions)).toMatchObject({ valueUsd: 5, costUsd: 5, pnlUsd: 0 });
});

it("groups by period come with groupBy only, and a bad period is refused", async () => {
  buy({ out: WSOL, amount: "100000000", usd: 16, daysAgo: 40 });
  buy({ strategy: "s2", out: NVDA_SOL, amount: "10000000", usd: 12, daysAgo: 2 });
  expect(await get<Portfolio>("/api/portfolio")).not.toHaveProperty("groups");
  const p = await get<Portfolio>("/api/portfolio?groupBy=strategy&days=30");
  // SOL stood at what was paid (no history) and is worth $20 now; the share came in the period: $15 for $12.
  expect(Object.fromEntries(p.groups!.map((g) => [g.key, [Math.round(g.gainUsd), Math.round(g.addedUsd)]]))).toEqual({ s1: [4, 0], s2: [3, 12] });
  expect((await server.inject({ url: "/api/portfolio?groupBy=strategy&days=0" })).statusCode).toBe(400);
});

it("a strategy asked for alone is shown in its own mode, with its own skipped buys", async () => {
  buy({ out: WSOL, amount: "50000000", usd: 5 });
  buy({ strategy: "s2", mode: "paper", out: WSOL, amount: "50000000", usd: 8 });
  token("solana", ODD, "ODD", 6, 1);
  app.store.db.prepare("UPDATE tokens SET market = NULL WHERE address = ?").run(ODD);
  buy({ strategy: null, kind: "manual_buy", out: ODD, amount: "10000000", usd: null });
  expect(await get<Portfolio>("/api/portfolio?strategyId=s2")).toMatchObject({ mode: "paper", positions: [{ costUsd: 8 }] });
  expect(await get<Portfolio>("/api/portfolio?strategyId=s2&mode=live")).toMatchObject({ mode: "live", positions: [] });
  expect(await get<Portfolio>("/api/portfolio?strategyId=s1")).toMatchObject({ mode: "live", skipped: 0 });
  expect((await get<Portfolio>("/api/portfolio")).skipped).toBe(1);
});

it("an asset of a strategy asked for alone has its history in that strategy's mode too", async () => {
  buy({ out: WSOL, amount: "50000000", usd: 5 });
  buy({ strategy: "s2", mode: "paper", out: WSOL, amount: "50000000", usd: 8 });
  const { assets } = await get<Portfolio>("/api/portfolio?strategyId=s2");
  const h = await get<PortfolioAssetHistory>(`/api/portfolio/asset?strategyId=s2&id=${encodeURIComponent(assets[0]!.id)}`);
  expect(h.buys).toMatchObject([{ usd: 8, strategyId: "s2" }]);
});

it("a sold asset without daily prices still says its days are estimated, and leaves no dust", async () => {
  buy({ out: WSOL, amount: "1000000000", usd: 100, daysAgo: 100 });
  buy({ kind: "manual_buy", strategy: null, assetIn: WSOL, amountIn: "1000000000", out: SOL_USDC, amount: "200000000", usd: 200, daysAgo: 5 });
  const p = await get<Portfolio>("/api/portfolio?groupBy=asset&days=30");
  expect(p.assets[0]).toMatchObject({ estimated: true, stale: false });
  expect(p.groups![0]).toMatchObject({ gainUsd: 100, addedUsd: -200 });
  expect((await get<Portfolio>("/api/portfolio?groupBy=asset&days=3")).groups![0]).toMatchObject({ gainUsd: 0, addedUsd: 0, gainPct: null });
});

it("an asset's history: the stored closes, today's price, and its buys", async () => {
  buy({ out: WSOL, amount: "100000000", usd: 16, daysAgo: 2 });
  const day = (n: number) => at(n).slice(0, 10);
  new PriceDaysStore(app.store).saveCloses([{ chain: "solana", address: WSOL }], day(2), day(1), [
    { chain: "solana", address: WSOL, day: day(2), priceUsd: 170 },
    { chain: "solana", address: WSOL, day: day(1), priceUsd: 180 },
  ]);
  const { assets } = await get<Portfolio>("/api/portfolio");
  expect(assets[0]!.estimated).toBe(false);
  const h = await get<PortfolioAssetHistory>(`/api/portfolio/asset?id=${encodeURIComponent(assets[0]!.id)}`);
  expect(h.series.map((s) => Math.round(s.valueUsd / s.quantity))).toEqual([170, 180, 200]);
  expect(h.buys).toMatchObject([{ usd: 16, priceUsd: 160, strategyId: "s1" }]);
});

it("a sale is worth the dollars that came back, not the market value of what was given", async () => {
  buy({ out: WSOL, amount: "100000000", usd: 20, daysAgo: 3 });
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "100000000", out: SOL_USDC, amount: "18000000", usd: 20, daysAgo: 1 });
  const p = await get<Portfolio>("/api/portfolio");
  // The fee of the sale stays with what was sold.
  expect(rollup(p.positions)).toMatchObject({ valueUsd: 0, realizedUsd: -2, pnlUsd: -2, feesUsd: 0.04 });
});

it("kept stablecoins spent by hand move on: they are not counted twice", async () => {
  app.store.db.prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES ('b1', 's1', ?, ?)").run(JSON.stringify({ cashKeptUsd: 20 }), at(2));
  buy({ kind: "manual_buy", strategy: null, amountIn: "15000000", out: WSOL, amount: "75000000", usd: 15, daysAgo: 1 });
  const p = await get<Portfolio>("/api/portfolio");
  expect(rollup(p.positions)).toMatchObject({ valueUsd: 20, investedUsd: 20, realizedUsd: 0 });
});

it("money kept by a lane is on the lane's chain, and money kept without a buy is real", async () => {
  app.store.db.prepare("INSERT INTO strategy_lanes (strategy_id, chain, wallet_id) VALUES ('s1', 'bsc', 'w_bsc')").run();
  app.store.db
    .prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES ('b1', 's1', ?, ?)")
    .run(JSON.stringify({ cashKeptUsd: 20, lane: "bsc" }), at(2));
  const p = await get<Portfolio>("/api/portfolio");
  expect(p).toMatchObject({ mode: "live", positions: [{ chain: "bsc", valueUsd: 20 }] });
});

it("reads each token once, however many trades it has", async () => {
  for (let i = 0; i < 50; i++) buy({ out: NVDA_SOL, amount: "1000000", usd: 1.5, daysAgo: i % 5 });
  const read = vi.spyOn(app.store, "getToken");
  await get<Portfolio>("/api/portfolio");
  expect(read.mock.calls.filter(([, address]) => address === NVDA_SOL).length).toBeLessThan(5);
});

const ageMarket = (address: string, days: number) =>
  app.store.db.prepare("UPDATE tokens SET market = json_set(market, '$.updatedAt', ?) WHERE address = ?").run(at(days), address);

it("a price nobody could renew for a day is still the value, and is said to be old", async () => {
  buy({ out: WSOL, amount: "500000000", usd: 90 });
  expect((await get<Portfolio>("/api/portfolio")).assets).toMatchObject([{ symbol: "SOL", stale: false }]);
  ageMarket(WSOL, 2);
  const p = await get<Portfolio>("/api/portfolio");
  expect(p.assets).toMatchObject([{ symbol: "SOL", stale: true }]);
  expect(rollup(p.positions).valueUsd).toBeCloseTo(100);
});

it("a share's last price of the week is not an old one on Sunday", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-13T12:00:00Z") });
  try {
    buy({ out: NVDA_SOL, amount: "10000000", usd: 10 });
    ageMarket(NVDA_SOL, 9);
    const unknown = { marketCapUsd: null, volume24hUsd: null, change24hPct: null };
    const quote = (asOf: string) =>
      app.store.setShareQuote([{ chain: "solana", address: NVDA_SOL }], { priceUsd: 160, ...unknown, scope: "asset", source: "xstocks", asOf });
    quote(new Date(lastPriced(Date.now())).toISOString());
    const p = await get<Portfolio>("/api/portfolio");
    expect(p.assets).toMatchObject([{ kind: "stock", stale: false }]);
    expect(rollup(p.positions).valueUsd).toBeCloseTo(16);
    quote(at(4));
    expect((await get<Portfolio>("/api/portfolio")).assets).toMatchObject([{ stale: true }]);
  } finally {
    vi.useRealTimers();
  }
});

it("analytics rests on the stored prices: an old one is not asked for again while the panel waits", async () => {
  configured();
  buy({ out: WSOL, amount: "500000000", usd: 90 });
  ageMarket(WSOL, 10 / 1_440);
  const ask = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  try {
    const a = await get<Analytics>("/api/analytics?range=all");
    expect(a.totals.currentValueUsd).toBeCloseTo(100);
    expect(strategyOf(a, "s1").holdings).toMatchObject([{ symbol: "SOL", valueUsd: 100, priceBasis: "market" }]);
    expect(ask).not.toHaveBeenCalled();
  } finally {
    ask.mockRestore();
  }
});

it("analytics' days count what confirmed, what failed and every fee paid, real trades unless asked", async () => {
  configured();
  const day = (daysAgo: number) => at(daysAgo).slice(0, 10);
  buy({ out: WSOL, amount: "50000000", usd: 10 });
  buy({ kind: "manual_buy", strategy: null, out: WSOL, amount: "50000000", usd: 7 });
  // A conversion's money counts when the stock is bought with it; its fee was paid here.
  buy({ out: SOL_USDC, amount: "1000000", usd: 5, params: { convertFor: "x" } });
  buy({ out: WSOL, amount: "0", usd: 3, status: "failed" });
  buy({ out: WSOL, amount: "0", usd: 3, status: "skipped" });
  buy({ kind: "withdraw", out: WSOL, amount: "0", usd: 100 });
  buy({ out: WSOL, amount: "50000000", usd: 4, daysAgo: 1 });
  buy({ mode: "paper", out: WSOL, amount: "50000000", usd: 50, daysAgo: 1 });
  const real = await get<Analytics>("/api/analytics?range=30d&includePaper=false");
  expect(real.daily).toEqual([
    { day: day(3), buys: 2, volumeUsd: 17, feesUsd: expect.closeTo(0.1), failed: 1 },
    { day: day(1), buys: 1, volumeUsd: 4, feesUsd: 0.02, failed: 0 },
  ]);
  expect(real.totals.successRate).toBe(0.75);
  const all = await get<Analytics>("/api/analytics?range=30d&includePaper=true");
  expect(all.daily[1]).toEqual({ day: day(1), buys: 2, volumeUsd: 54, feesUsd: 0.04, failed: 0 });
});

/** Home's figures: one mode, purchases by the portfolio's own rules. */
const daily = () => get<AnalyticsDaily>("/api/analytics/daily");
const dayOf = (daysAgo: number) => at(daysAgo).slice(0, 10);

it("the days of Home are the real buys alone, and add up to what the portfolio bought", async () => {
  buy({ out: WSOL, amount: "50000000", usd: 10 });
  buy({ mode: "paper", out: WSOL, amount: "50000000", usd: 50 });
  buy({ mode: "paper", out: WSOL, amount: "0", usd: 3, status: "failed" });
  buy({ out: WSOL, amount: "0", usd: 3, status: "failed" });
  // Turned back into dollars, or into the coin another buy is paid with: the fee counts, a purchase it is not.
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "25000000", out: SOL_USDC, amount: "6000000", usd: 6 });
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "25000000", out: SOL_USDC, amount: "0", usd: 6, status: "failed" });
  buy({ out: SOL_USDC, amount: "1000000", usd: 5, params: { convertFor: "x" } });
  // One asset into another moves the money on, and the stablecoin share is kept: both are in the portfolio as bought.
  buy({ kind: "manual_buy", strategy: null, assetIn: NATIVE, amountIn: "5000000", out: NVDA_SOL, amount: "1000000", usd: 1, daysAgo: 1 });
  buy({ out: SOL_USDC, amount: "2000000", usd: 2, params: { cash: 1 }, daysAgo: 1 });
  buy({ chain: "bsc", kind: "manual_buy", strategy: null, assetIn: NVDA_BSC, out: BSC_USDT, amount: "1000000000000000000", usd: 1, daysAgo: 1 });
  const a = await daily();
  const none = { deposits: 0, depositsUsd: 0 };
  expect(a).toEqual({
    mode: "live",
    days: [
      { day: dayOf(3), buys: 1, volumeUsd: 10, feesUsd: expect.closeTo(0.1), failed: 1, ...none },
      { day: dayOf(1), buys: 2, volumeUsd: 3, feesUsd: expect.closeTo(0.06), failed: 0, ...none },
    ],
  });
  const bought = rollup((await get<Portfolio>("/api/portfolio")).positions);
  expect(a.days.reduce((n, d) => n + d.volumeUsd, 0)).toBeCloseTo(bought.boughtUsd, 8);
  expect(a.days.reduce((n, d) => n + d.buys, 0)).toBe(bought.buys);
});

it("the days of Home are the test buys while there are no real ones", async () => {
  expect(await daily()).toEqual({ mode: "paper", days: [] });
  buy({ mode: "paper", out: WSOL, amount: "50000000", usd: 50 });
  buy({ out: WSOL, amount: "0", usd: 3, status: "failed" });
  expect(await daily()).toMatchObject({ mode: "paper", days: [{ buys: 1, volumeUsd: 50, failed: 0 }] });
  // Money kept without a buy is real, as on the portfolio page.
  app.store.db.prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES ('b1', 's1', ?, ?)").run(JSON.stringify({ cashKeptUsd: 2 }), at(1));
  expect(await daily()).toMatchObject({ mode: "live", days: [{ buys: 0, volumeUsd: 0, failed: 1 }] });
});

it("the days of Home count every deposit of the owner's, however many, in the same mode", async () => {
  const add = app.store.db.prepare(
    `INSERT INTO deposits (id, chain, wallet_id, tx_hash, log_index, asset, amount, block_number, block_time, status, usd_value, simulated, note, detected_at)
     VALUES (?, 'solana', 'w_sol', ?, 0, ?, '1', '1', 1, ?, ?, ?, ?, ?)`,
  );
  const deposit = (usd: number | null, over: { status?: string; simulated?: number; note?: string; daysAgo?: number } = {}) => {
    const id = `d${++seq}`;
    add.run(id, id, SOL_USDC, over.status ?? "confirmed", usd, over.simulated ?? 0, over.note ?? null, at(over.daysAgo ?? 3));
  };
  buy({ out: WSOL, amount: "50000000", usd: 10, daysAgo: 1 });
  for (let i = 0; i < 501; i++) deposit(2);
  deposit(null, { note: "Below the smallest deposit" });
  deposit(100, { simulated: 1 });
  deposit(100, { status: "ignored" });
  deposit(100, { note: "lane:m1" });
  deposit(4, { daysAgo: 1 });
  expect(await daily()).toEqual({
    mode: "live",
    days: [
      { day: dayOf(3), buys: 0, volumeUsd: 0, feesUsd: 0, failed: 0, deposits: 502, depositsUsd: 1002 },
      { day: dayOf(1), buys: 1, volumeUsd: 10, feesUsd: 0.02, failed: 0, deposits: 1, depositsUsd: 4 },
    ],
  });
});

it("the days of Home are open to the keys that may read the analytics, and to nobody without one", async () => {
  configured();
  buy({ out: WSOL, amount: "50000000", usd: 10 });
  const made = (await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } })).json() as { secret: string };
  for (const [authorization, status] of [
    [`Bearer ${made.secret}`, 200],
    ["Bearer nothing", 401],
  ] as const)
    for (const url of ["/api/analytics", "/api/analytics/daily"])
      expect((await server.inject({ url, headers: { authorization } })).statusCode, url).toBe(status);
});

it("the overview's day is of the mode it names, and reads no failure older than that", async () => {
  buy({ out: WSOL, amount: "50000000", usd: 10, daysAgo: 0 });
  buy({ mode: "paper", out: WSOL, amount: "50000000", usd: 50, daysAgo: 0 });
  buy({ mode: "paper", out: WSOL, amount: "0", usd: 3, status: "failed", daysAgo: 0 });
  buy({ out: WSOL, amount: "0", usd: 3, status: "failed", daysAgo: 2 });
  const prepare = vi.spyOn(app.store.db, "prepare");
  expect(await get<Overview>("/api/overview")).toMatchObject({ tradingMode: "paper", volume24hUsd: 50, fees24hUsd: 0.04, counts: { failed24h: 1 } });
  const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("status = 'failed'"));
  prepare.mockRestore();
  expect(asked).toHaveLength(1);
  const plan = app.store.db.prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).all(at(1));
  expect(plan).toEqual([expect.objectContaining({ detail: "SEARCH executions USING INDEX executions_created (created_at>?)" })]);
  app.store.updateSettings({ tradingMode: "live" });
  expect(await get<Overview>("/api/overview")).toMatchObject({ tradingMode: "live", volume24hUsd: 10, fees24hUsd: 0.02, counts: { failed24h: 1 } });
});

describe("the day of a buy is the day it went through", () => {
  const day = (daysAgo: number) => at(daysAgo).slice(0, 10);
  /** Planned a minute before midnight UTC, through a minute after it. */
  const overMidnight = { planned: `${day(3)}T23:59:00.000Z`, confirmed: `${day(2)}T00:01:00.000Z` };

  it("Home, the analytics and the portfolio's history name the same day; what failed keeps the day it was planned", async () => {
    configured();
    buy({ out: WSOL, amount: "100000000", usd: 15, ...overMidnight });
    buy({ out: WSOL, amount: "0", usd: 7, status: "failed", planned: overMidnight.planned });
    const daily = await get<AnalyticsDaily>("/api/analytics/daily");
    expect(daily.days.map((d) => [d.day, d.buys, d.volumeUsd, d.failed])).toEqual([
      [day(3), 0, 0, 1],
      [day(2), 1, 15, 0],
    ]);
    const analytics = await get<Analytics>("/api/analytics?range=all");
    expect(analytics.daily.map((d) => [d.day, d.buys, d.failed])).toEqual([
      [day(3), 0, 1],
      [day(2), 1, 0],
    ]);
    const p = await get<Portfolio>("/api/portfolio");
    expect(p.series.find((x) => x.investedUsd > 0)?.day).toBe(day(2));
    expect(p.positions[0]?.firstBuyAt).toBe(overMidnight.confirmed);
  });

  it("a buy from before the time was kept counts on the day it was planned", async () => {
    buy({ out: WSOL, amount: "100000000", usd: 15, planned: overMidnight.planned });
    expect((await get<AnalyticsDaily>("/api/analytics/daily")).days.map((d) => [d.day, d.buys])).toEqual([[day(3), 1]]);
    expect((await get<Portfolio>("/api/portfolio")).series.find((x) => x.investedUsd > 0)?.day).toBe(day(3));
  });

  it("the cost basis stays, and a sale takes its share of what was held when it went through", async () => {
    const held = async () => {
      const { positions } = await get<Portfolio>("/api/portfolio");
      const [p] = positions.filter((x) => x.quantity > 0);
      return p && { quantity: p.quantity, costUsd: p.costUsd, boughtUsd: p.boughtUsd };
    };
    buy({ out: WSOL, amount: "100000000", usd: 10, daysAgo: 6 });
    buy({ out: WSOL, amount: "100000000", usd: 20, daysAgo: 5 });
    const before = await held();
    expect(before).toMatchObject({ costUsd: 30, boughtUsd: 30 });
    app.store.db.exec("UPDATE executions SET confirmed_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+1 day')");
    expect(await held()).toEqual(before);
    // Planned before the sale, through after it: the sale took half of the $30, not a third of the $60.
    buy({ out: WSOL, amount: "100000000", usd: 30, planned: at(3.5), confirmed: at(2) });
    buy({
      kind: "manual_buy",
      strategy: null,
      assetIn: "native",
      amountIn: "100000000",
      out: SOL_USDC,
      amount: "18000000",
      usd: 18,
      planned: at(3),
      confirmed: at(3),
    });
    expect((await held())?.costUsd).toBeCloseTo(45, 6);
  });

  it("the store writes the time once, when the buy is confirmed", () => {
    const planned = app.store.insertExecution({
      kind: "auto_buy",
      mode: "live",
      status: "submitted",
      chain: "solana",
      walletId: "w_sol",
      depositId: null,
      strategyId: "s1",
      parentId: null,
      assetIn: SOL_USDC,
      assetOut: WSOL,
      amountIn: "1000000",
      toAddress: null,
    })!;
    const kept = () => (app.store.db.prepare("SELECT confirmed_at AS at FROM executions WHERE id = ?").get(planned.id) as { at: string | null }).at;
    app.store.updateExecution(planned.id, { usdValue: 1 });
    expect(kept()).toBeNull();
    const done = app.store.updateExecution(planned.id, { status: "confirmed", actualOut: "1" });
    expect(kept()).toBe(done.updatedAt);
    app.store.db.prepare("UPDATE executions SET confirmed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(planned.id);
    app.store.updateExecution(planned.id, { status: "confirmed", feeUsd: 0.1 });
    expect(kept()).toBe("2026-01-01T00:00:00.000Z");
  });
});
