import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, REPAIR_CONFIRMATION, type ReconciliationReport, type RepairResult, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";

/**
 * The Tech Future 20 incident, replayed on the simulator chain: a 3.80 USDT deposit into a basket of 20 tokenized stocks, at most
 * 20 tokens a batch, a 1% premium limit and a 1% price-impact limit. Some shares have no reference price (the issuer's API answers
 * `{"quote": null}`), some pools are too thin for even $0.19, and Jupiter answers TOKEN_NOT_TRADABLE for INTUx.
 *
 * Before the fix, each INTUx buy was retried five times and then marked failed without giving its money back: nine such buys took
 * 0.630202 USDT out of the pot (3.800000 → 3.169798) with no transaction behind them, and the batches kept planning INTUx again.
 * These tests hold the engine to: every unit of the deposit is in exactly one place after every failure; a token that can't be
 * bought is asked about once and set aside; and the books an older engine left behind can be repaired, once, by the owner.
 */

const E18 = 10n ** 18n;
const mUSD = MOCK_TOKENS[0]!.address; // the simulator's dollar, 6 decimals like USDT
const PASSWORD = "correct horse battery staple";
const DEPOSIT = 3_800_000n; // 3.80
/** A Wednesday, 10:00 in New York: the US session is open, so the issuer's price counts as current. */
const SESSION = new Date("2026-12-16T15:00:00Z");

const TICKERS = [
  "AAPL",
  "MSFT",
  "NVDA",
  "GOOGL",
  "AMZN",
  "META",
  "TSLA",
  "AVGO",
  "ORCL",
  "CRM",
  "ADBE",
  "AMD",
  "INTC",
  "CSCO",
  "QCOM",
  "TXN",
  "INTU",
  "NOW",
  "IBM",
  "NFLX",
] as const;
/** No reference price from the issuer (it answers null), and no other source configured. */
const NO_REFERENCE = new Set(["NOW", "IBM"]);
/** A pool of $10 a side: $0.19 moves the price by about 2%, over the 1% limit. */
const THIN = new Set(["ORCL", "CRM"]);
const tokenOf = (ticker: string) => `0x${(0xf00 + TICKERS.indexOf(ticker as (typeof TICKERS)[number])).toString(16).padStart(40, "0")}`;
const INTU = tokenOf("INTU");

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(method: "GET" | "POST", url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, ...(headers ? { headers } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(): Promise<Wallet> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  expect(res.status).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, E18); // gas money, before any strategy: nobody's pot
  await app.monitor.tick("mock");
  return res.body;
}

async function registerBasketTokens(): Promise<void> {
  for (const ticker of TICKERS) {
    const address = tokenOf(ticker);
    registerMockToken({
      address,
      symbol: `${ticker}x`,
      name: `${ticker} xStock`,
      decimals: 8,
      priceUsd: 200,
      ...(THIN.has(ticker) ? { poolDepthUsd: 10 } : {}),
    });
    await app.catalog.ensure("mock", address);
    app.store.setTokenStock("mock", address, {
      provider: "xstocks",
      ticker,
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
  }
}

/** Tech Future 20: every token at 5%, up to 20 a batch, 1% premium and price impact, stock hours "any", catch-up off. */
async function techFuture20(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Tech Future 20",
    chain: "mock",
    items: TICKERS.map((t) => ({ token: tokenOf(t), weightBps: 500 })),
  });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Tech Future 20",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    maxAssetsPerBuy: 20,
    maxPriceImpactBps: 100,
    maxFeePct: 1,
    catchUpBps: 0,
    stockRules: { tradingHours: "any", maxPremiumPct: 1 },
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** A real (not simulated) USDT deposit, picked up by the monitor and planned by the scheduler. */
async function depositUsdt(w: Wallet, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!);
}

async function driveAll(rows: ExecutionRow[]): Promise<ExecutionRow[]> {
  const out: ExecutionRow[] = [];
  for (const e of rows) out.push(await app.executor.drive(e.id));
  return out;
}

/** The pot's books for the dollar: every unit of what was deposited is in exactly one place. */
function books(strategyId: string) {
  const r = reconcileStrategy(app.store, strategyId)!;
  const a = r.assets.find((x) => x.asset === mUSD)!;
  const n = (k: keyof typeof a) => BigInt(a[k] as string);
  return {
    report: r,
    deposited: n("deposited"),
    available: n("available"),
    spent: n("spent"),
    inFlight: n("inFlight"),
    orphaned: n("orphaned"),
    unbacked: n("unbacked"),
    unexplained: n("unexplained"),
  };
}

let quoteCalls: string[];

beforeEach(async () => {
  // The clock starts in the session and runs on: request pacing needs time to pass.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(SESSION);
  dir = mkdtempSync(join(tmpdir(), "diversify-incident-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  // Solana-like fees: a buy costs a tiny share of a few dollars, so 20 legs of $0.19 are within a 1% fee limit.
  app.chains.mock.feeDivisor = 1_000n;
  app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (2n * 10n ** 16n).toString() } }); // 0.02
  await registerBasketTokens();
  // The issuer's price API: the share price for most, {"quote": null} for the shares it has no price for.
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    const m = /^https:\/\/api\.xstocks\.fi\/api\/v2\/public\/assets\/([A-Z]+)x\/price-data$/.exec(url);
    if (m) return Response.json({ quote: NO_REFERENCE.has(m[1]!) ? null : 200 });
    throw new Error(`no such request in this test: ${url}`);
  });
  // Jupiter: INTUx can't be routed. Every other quote is the simulator's pool.
  quoteCalls = [];
  const mock = app.chains.mock;
  const real = mock.quote.bind(mock);
  vi.spyOn(mock, "quote").mockImplementation(async (req) => {
    quoteCalls.push(req.assetOut);
    if (req.assetOut === INTU) throw new JupiterError("Jupiter quote failed (HTTP 400): The token is not tradable", 400, "TOKEN_NOT_TRADABLE");
    return real(req);
  });
});
afterEach(async () => {
  // A route may have started an executor tick in the background (execute_run): let it finish before the database closes.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await app.executor.drain(5_000);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("Tech Future 20: a 3.80 USDT deposit into 20 tokenized stocks", () => {
  it("buys what can be bought, sets the rest aside, and accounts for every unit of the deposit", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const legs = await depositUsdt(w, DEPOSIT);
    expect(legs.filter((e) => e.kind === "auto_buy")).toHaveLength(20);
    const done = await driveAll(legs);

    const by = (ticker: string) => done.find((e) => e.assetOut === tokenOf(ticker))!;
    const bought = done.filter((e) => e.status === "confirmed");
    expect(bought).toHaveLength(15);
    expect(by("INTU")).toMatchObject({ status: "skipped" });
    expect(by("INTU").error).toMatch(/^Deferred: the token is not tradable: .*TOKEN_NOT_TRADABLE|not tradable/);
    for (const t of NO_REFERENCE) expect(by(t).error).toMatch(/no reference share price/);
    for (const t of THIN) expect(by(t).error).toMatch(/Price impact .* exceeds the 1\.00% limit/);
    // Nothing that was held back signed anything.
    for (const e of done.filter((x) => x.status !== "confirmed")) expect(e.txs).toEqual([]);

    // Every unit is in one place: bought, or back in the pot. Nothing orphaned, nothing unexplained.
    const b = books(s.id);
    expect(b.deposited).toBe(DEPOSIT);
    expect(b.spent + b.available).toBe(DEPOSIT);
    expect(b.inFlight).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.unexplained).toBe(0n);
    expect(b.report.balanced).toBe(true);
    const heldBack = done.filter((e) => e.status !== "confirmed").reduce((sum, e) => sum + BigInt(e.amountIn), 0n);
    expect(b.available).toBe(heldBack);
    // The wallet holds exactly what the pot says is left.
    expect(await app.chains.mock.getBalance(w.address, mUSD)).toBe(b.available);
  });

  it("asks Jupiter about INTUx once, sets it aside, and keeps its share in the pot for it: nothing moves to the other tokens", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    await driveAll(await depositUsdt(w, DEPOSIT));
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1); // no retries of a route that doesn't exist

    const status = app.store.getAssetStatus("mock", INTU)!;
    expect(status).toMatchObject({ state: "unavailable", reasonCode: "not_tradable", errorClass: "asset", failures: 1 });
    // An hour, ±10%, from the failure itself: the clock has run on since.
    const wait = status.nextCheckAt - Date.parse(status.lastFailureAt!);
    expect(wait).toBeGreaterThanOrEqual(54 * 60_000);
    expect(wait).toBeLessThanOrEqual(66 * 60_000);
    const keptForIntu = () =>
      app.store
        .openCredits(s.id)
        .filter((c) => c.reservedFor === INTU)
        .reduce((sum, c) => sum + BigInt(c.amount), 0n);
    expect(keptForIntu()).toBe(190_000n); // its 5% of 3.80, back in the pot, reserved for it

    // The next deposit is split by the weights as always: every other token gets exactly its 5%, INTUx's 5% joins its reserve.
    const again = (await depositUsdt(w, 1_000_000n)).filter((e) => e.kind === "auto_buy");
    expect(again.some((e) => e.assetOut === INTU)).toBe(false);
    for (const e of again.filter((x) => !["NOW", "IBM", "ORCL", "CRM"].some((t) => x.assetOut === tokenOf(t)))) expect(e.amountIn).toBe("50000");
    expect(keptForIntu()).toBe(240_000n);
    expect(app.store.getKv<Record<string, number>>(`owed:${s.id}`)?.[INTU]).toBeUndefined();
    await driveAll(again);
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1);
    const b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT + 1_000_000n);
    expect(b.orphaned).toBe(0n);
    expect(b.unexplained).toBe(0n);

    // Once INTUx can be bought again, its whole reserve buys it, in a batch of its own: no new deposit needed.
    app.store.db.exec("DELETE FROM asset_status");
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      quoteCalls.push(req.assetOut);
      return (await import("../src/chains/mock/driver.ts")).MockDriver.prototype.quote.call(app.chains.mock, req);
    });
    await app.scheduler.tick();
    const intu = app.store.listExecutions({ kind: "auto_buy", limit: 200, offset: 0 }).items.filter((e) => e.assetOut === INTU && e.status === "pending");
    expect(intu.map((e) => e.amountIn)).toEqual(["240000"]);
    expect((await app.executor.drive(intu[0]!.id)).status).toBe("confirmed");
    expect(keptForIntu()).toBe(0n);
    expect(books(s.id).unexplained).toBe(0n);
  });

  it("with unavailableFunds 'redistribute' the batch spends INTUx's share on the others, and INTUx is owed it", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { unavailableFunds: "redistribute" });
    await driveAll(await depositUsdt(w, DEPOSIT));
    const again = await depositUsdt(w, 1_000_000n);
    expect(again.some((e) => e.assetOut === INTU)).toBe(false);
    const owed = app.store.getKv<Record<string, number>>(`owed:${s.id}`) ?? {};
    expect(owed[INTU]).toBeGreaterThan(0.19);
    expect(app.store.openCredits(s.id).some((c) => c.reservedFor !== null)).toBe(false);
    await driveAll(again);
    const b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT + 1_000_000n);
    expect(b.unexplained).toBe(0n);
  });

  it("a buy of INTUx planned before it was set aside goes back to the pot without a quote", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const first = await depositUsdt(w, DEPOSIT);
    const intu = first.find((e) => e.assetOut === INTU)!;
    // A second strategy's leg of INTUx, or one an older engine planned: queued while the first is still pending.
    await driveAll(first);
    const queued = app.store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      batchId: intu.batchId,
      assetIn: mUSD,
      assetOut: INTU,
      amountIn: "190000",
      toAddress: null,
      params: { legToken: INTU, kind: "second leg" },
    });
    expect(queued).toBeNull(); // one leg per (batch, input, output): the unique index refuses a second one
    const calls = quoteCalls.length;
    const other = app.store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      assetIn: mUSD,
      assetOut: INTU,
      amountIn: "190000",
      toAddress: null,
    })!;
    const done = await app.executor.drive(other.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/checked again after/);
    expect(quoteCalls.length).toBe(calls); // no quote for a token set aside
    expect(app.store.returnedCredit(other.id)).toMatchObject({ amount: "190000" });
  });
});

describe("the books after failures", () => {
  it("a buy the limits make smaller gives the rest back once, at its confirmation", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxTradeUsd: 0.1 });
    const done = await driveAll(await depositUsdt(w, DEPOSIT));
    const partial = done.filter((e) => e.status === "confirmed");
    expect(partial.length).toBeGreaterThan(0);
    for (const e of partial) {
      expect(BigInt(e.amountIn)).toBeLessThanOrEqual(100_000n);
      const back = app.store.returnedCredit(e.id)!;
      expect(BigInt(back.amount) + BigInt(e.amountIn)).toBe(BigInt(e.params.potAmountIn as string));
    }
    const b = books(s.id);
    expect(b.spent + b.available).toBe(DEPOSIT);
    expect(b.orphaned).toBe(0n);
    expect(b.unexplained).toBe(0n);
  });

  it("HTTP 429 and 500 from the aggregator are retried with a growing, jittered wait; after the last attempt the money goes back", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const legs = await depositUsdt(w, DEPOSIT);
    const leg = legs.find((e) => e.assetOut === tokenOf("AAPL"))!;
    let n = 0;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async () => {
      n++;
      throw n % 2
        ? new JupiterError("Jupiter rate limit reached (HTTP 429)", 429, null)
        : new JupiterError("Jupiter quote failed (HTTP 500): upstream", 500, null);
    });
    const one = await app.executor.drive(leg.id, 1);
    expect(one.status).toBe("pending");
    expect(one.nextAttemptAt - Date.now()).toBeGreaterThanOrEqual(24_000); // 30 s ±20%: an outage is not hammered
    expect(app.store.hasReturnedCredit(leg.id)).toBe(false);
    for (let i = 0; i < 6; i++) {
      app.store.updateExecution(leg.id, { nextAttemptAt: 0 });
      await app.executor.drive(leg.id, 1);
    }
    const last = app.store.getExecution(leg.id)!;
    expect(last.status).toBe("failed");
    expect(last.attempts).toBe(5);
    expect(app.store.returnedCredit(leg.id)).toMatchObject({ amount: leg.amountIn });
    expect(app.store.getKv<{ until: number }>(`cooldown:${s.id}`)!.until).toBeGreaterThan(Date.now());
    // A token an outage made fail is not blamed for it.
    expect(app.store.getAssetStatus("mock", tokenOf("AAPL"))).toBeNull();
  });

  it("an RPC that fails while a buy is prepared moves no money; the buy goes on once it answers", async () => {
    const w = await setupWallet();
    await techFuture20(w.id);
    const leg = (await depositUsdt(w, DEPOSIT)).find((e) => e.assetOut === tokenOf("AAPL"))!;
    const balance = vi.spyOn(app.chains.mock, "getBalance").mockRejectedValueOnce(new Error("fetch failed: ECONNRESET"));
    const one = await app.executor.drive(leg.id, 1);
    expect(one).toMatchObject({ status: "pending", txs: [] });
    expect(app.store.hasReturnedCredit(leg.id)).toBe(false);
    balance.mockRestore();
    app.store.updateExecution(leg.id, { nextAttemptAt: 0 });
    expect((await app.executor.drive(leg.id)).status).toBe("confirmed");
  });

  it("a stop between the final status and the credit can't happen: both are one transaction", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const leg = (await depositUsdt(w, DEPOSIT)).find((e) => e.assetOut === INTU)!;
    // The credit write fails (a crash at that instant): the status change is rolled back with it, nothing is half done.
    const add = vi.spyOn(app.store, "addCredit").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });
    await expect(app.executor.drive(leg.id, 1)).rejects.toThrow(/disk I\/O error/);
    expect(app.store.getExecution(leg.id)!.status).not.toBe("skipped");
    expect(app.store.hasReturnedCredit(leg.id)).toBe(false);
    add.mockRestore();
    // After the restart the buy runs again (the token is already set aside, so without a quote) and settles once.
    app.executor.recover();
    app.store.updateExecution(leg.id, { nextAttemptAt: 0 });
    expect((await app.executor.drive(leg.id)).status).toBe("skipped");
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE source_execution_id = ?").get(leg.id)).toEqual({ n: 1 });
    expect(books(s.id).orphaned).toBe(0n);
  });

  it("a buy whose money an older engine already returned, left runnable by a stop, is never run", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const leg = (await depositUsdt(w, DEPOSIT)).find((e) => e.assetOut === tokenOf("AAPL"))!;
    app.store.addCredit({
      strategyId: s.id,
      walletId: w.id,
      depositId: null,
      sourceExecutionId: leg.id,
      asset: mUSD,
      amount: leg.amountIn,
      note: "Returned: older engine",
    });
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(leg.id);
    expect(done).toMatchObject({ status: "skipped", error: "Not bought: its money was already returned to the pot" });
    expect(sign).not.toHaveBeenCalled();
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE source_execution_id = ?").get(leg.id)).toEqual({ n: 1 });
  });

  it("the same deposit scanned again is credited once", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock");
    app.store.setCursor(w.id, "0"); // a rescan from the start (a restart that lost its cursor)
    await app.monitor.tick("mock");
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([DEPOSIT.toString()]);
  });

  it("a confirmed buy is not confirmed twice and gives nothing back twice", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxTradeUsd: 0.1 });
    const leg = (await depositUsdt(w, DEPOSIT)).find((e) => e.assetOut === tokenOf("AAPL"))!;
    const done = await app.executor.drive(leg.id);
    expect(done.status).toBe("confirmed");
    const again = await app.executor.drive(leg.id);
    expect(again).toEqual(done);
    const { settleUnspent } = await import("../src/engine/settlement.ts");
    expect(settleUnspent(app.store, again, "again").returned).toBe(0n);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE source_execution_id = ?").get(leg.id)).toEqual({ n: 1 });
    expect(books(s.id).orphaned).toBe(0n);
  });
});

describe("a token that stays untradable for a day", () => {
  it("costs a handful of quotes and buys, not one every few minutes", async () => {
    const w = await setupWallet();
    // Crypto-like tokens (no reference price needed), a deposit every hour for 24 hours.
    for (const ticker of TICKERS)
      app.store.db.prepare("UPDATE tokens SET asset_class = 'crypto', stock = NULL WHERE chain = 'mock' AND address = ?").run(tokenOf(ticker));
    const s = await techFuture20(w.id, { maxPriceImpactBps: 300 });
    const start = Date.now();
    let created = 0;
    for (let minute = 0; minute <= 24 * 60; minute += 5) {
      vi.setSystemTime(start + minute * 60_000);
      if (minute % 60 === 0) app.chains.mock.injectDeposit(w.address, mUSD, 1_000_000n);
      await app.monitor.tick("mock");
      await app.scheduler.tick();
      for (let i = 0; i < 40; i++) {
        const due = app.store.dueExecutions(["pending", "quoted", "simulated", "signed", "submitted"], 100);
        if (due.length === 0) break;
        await app.executor.tick();
      }
    }
    created = app.store.db.prepare("SELECT COUNT(*) n FROM executions WHERE asset_out = ?").get(INTU) as unknown as number;
    const intuBuys = Number((app.store.db.prepare("SELECT COUNT(*) n FROM executions WHERE asset_out = ?").get(INTU) as { n: number }).n);
    const intuQuotes = quoteCalls.filter((a) => a === INTU).length;
    // Waits of 1h, 2h, 4h, 8h, 16h (±10%) after the first failure: at most six looks in a day. The old engine: five quotes per buy,
    // a new buy every batch.
    expect(intuQuotes).toBeLessThanOrEqual(6);
    expect(intuBuys).toBeLessThanOrEqual(6);
    expect(created).toBeDefined();
    // The rest of the basket kept being bought, and the books still add up.
    const confirmed = Number(
      (app.store.db.prepare("SELECT COUNT(*) n FROM executions WHERE strategy_id = ? AND status = 'confirmed'").get(s.id) as { n: number }).n,
    );
    expect(confirmed).toBeGreaterThan(19 * 10);
    const b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(25n * 1_000_000n);
    expect(b.orphaned).toBe(0n);
    expect(b.unexplained).toBe(0n);
    // The event log grows with the buys, not with retries.
    const events = Number((app.store.db.prepare("SELECT COUNT(*) n FROM events WHERE type IN ('executor.retry', 'executor.failed')").get() as { n: number }).n);
    expect(events).toBe(0);
  });
});

describe("retry storm", () => {
  it("pauses a strategy that planned many buys in an hour and confirmed none, once, with the reason", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    for (let i = 0; i < 30; i++) {
      app.store.insertExecution({
        kind: "auto_buy",
        mode: "paper",
        status: "skipped",
        chain: "mock",
        walletId: w.id,
        depositId: null,
        strategyId: s.id,
        parentId: null,
        assetIn: mUSD,
        assetOut: INTU,
        amountIn: "1000",
        toAddress: null,
      });
    }
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    await app.scheduler.tick();
    expect(app.store.listExecutions({ status: "pending", limit: 10, offset: 0 }).total).toBe(0);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/retry storm: 30 buys planned in the last hour and none went through/);
    expect(app.store.listEvents({ type: "scheduler.retry_storm", limit: 10 })).toHaveLength(1);
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([DEPOSIT.toString()]); // the money waits in the pot
  });
});

describe("the books an older engine left: nine INTUx buys failed without giving their money back", () => {
  /** What the incident's database held: each batch spent the whole pot, its INTUx leg failed and kept its money, the rest came back. */
  function replayIncident(s: Strategy, w: Wallet): ExecutionRow[] {
    const intu = [70_022n, 70_022n, 70_022n, 70_022n, 70_022n, 70_022n, 70_022n, 70_022n, 70_026n];
    expect(intu.reduce((a, b) => a + b, 0n)).toBe(630_202n);
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    const failed: ExecutionRow[] = [];
    intu.forEach((amount, k) => {
      const batchId = `legacy-${k}`;
      const pot = app.store.openCredits(s.id);
      const total = pot.reduce((sum, c) => sum + BigInt(c.amount), 0n);
      app.store.consumeCredits(
        pot.map((c) => c.id),
        batchId,
      );
      app.store.insertBatch({
        id: batchId,
        strategyId: s.id,
        basketId: null,
        totalUsd: Number(total) / 1e6,
        plan: { legs: [], pot: { [mUSD]: total.toString() } },
      });
      const base = {
        mode: "live" as const,
        chain: "mock" as const,
        walletId: w.id,
        depositId: null,
        strategyId: s.id,
        parentId: null,
        batchId,
        assetIn: mUSD,
        toAddress: null,
      };
      const lost = app.store.insertExecution({ ...base, kind: "auto_buy", status: "pending", assetOut: INTU, amountIn: amount.toString() })!;
      failed.push(app.store.updateExecution(lost.id, { status: "failed", attempts: 5, error: "Jupiter quote failed (HTTP 400): TOKEN_NOT_TRADABLE" }));
      const other = app.store.insertExecution({
        ...base,
        kind: "auto_buy",
        status: "pending",
        assetOut: tokenOf("AAPL"),
        amountIn: (total - amount).toString(),
      })!;
      app.store.updateExecution(other.id, { status: "skipped", error: "Deferred: no reference share price; returned to the pot" });
      app.store.addCredit({
        strategyId: s.id,
        walletId: w.id,
        depositId: null,
        sourceExecutionId: other.id,
        asset: mUSD,
        amount: (total - amount).toString(),
        note: "Returned",
      });
    });
    return failed;
  }

  it("the report finds them, the dry run proposes exactly 0.630202, and only the owner's confirmed repair returns it, once", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    const failed = replayIncident(s, w);
    const pot = () => app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n);
    expect(pot()).toBe(3_169_798n); // the incident: 3.800000 → 3.169798

    const report = await call<ReconciliationReport>("GET", "/api/diagnostics/reconciliation");
    expect(report.status).toBe(200);
    const mine = report.body.strategies.find((r) => r.strategyId === s.id)!;
    expect(mine.balanced).toBe(false);
    expect(mine.orphans.map((o) => o.executionId).sort()).toEqual(failed.map((e) => e.id).sort());
    expect(mine.orphans.every((o) => o.txHash === null)).toBe(true);
    expect(mine.assets.find((a) => a.asset === mUSD)).toMatchObject({ deposited: "3800000", available: "3169798", orphaned: "630202", unexplained: "0" });

    const plan = await call<RepairResult>("GET", "/api/diagnostics/reconciliation/repair-plan");
    expect(plan.body.dryRun).toBe(true);
    expect(plan.body.items.reduce((sum, i) => sum + BigInt(i.amount), 0n)).toBe(630_202n);
    expect(pot()).toBe(3_169_798n); // a dry run changes nothing

    const ids = plan.body.items.map((i) => i.executionId);
    expect((await call("POST", "/api/diagnostics/reconciliation/repair", { executionIds: ids, confirm: "yes" })).status).toBe(400);
    const applied = await call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", { executionIds: ids, confirm: REPAIR_CONFIRMATION });
    expect(applied.status).toBe(200);
    expect(applied.body.applied).toBe(9);
    expect(pot()).toBe(DEPOSIT);

    const twice = await call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", { executionIds: ids, confirm: REPAIR_CONFIRMATION });
    expect(twice.body.applied).toBe(0);
    expect(pot()).toBe(DEPOSIT);
    const after = reconcileStrategy(app.store, s.id)!;
    expect(after.balanced).toBe(true);
    expect(after.assets.find((a) => a.asset === mUSD)).toMatchObject({ available: "3800000", orphaned: "0", unexplained: "0" });
    // A repaired buy can't be retried: its money is back in the pot.
    expect((await call("POST", `/api/executions/${failed[0]!.id}/retry`)).status).toBe(409);
  });

  it("an API key can read the report and the plan, never apply a repair", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    replayIncident(s, w);
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "admin" });
    expect(key.status).toBe(200);
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("GET", "/api/diagnostics/reconciliation/repair-plan", undefined, auth)).status).toBe(200);
    const res = await call("POST", "/api/diagnostics/reconciliation/repair", { executionIds: ["x"], confirm: REPAIR_CONFIRMATION }, auth);
    expect(res.status).toBe(403);
  });

  it("a buy with a transaction whose outcome isn't known is never repaired", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    const [first] = replayIncident(s, w);
    app.store.updateExecution(first!.id, {
      txs: [{ label: "swap", state: "submitted", signed: { hash: "0xabc", raw: "", validity: {} } }],
    });
    const r = reconcileStrategy(app.store, s.id)!;
    expect(r.orphans.map((o) => o.executionId)).not.toContain(first!.id);
    expect(r.uncertain.map((o) => o.executionId)).toContain(first!.id);
  });
});

describe("micro-buys and the rent of token accounts", () => {
  it("opens only the accounts the wallet's coin can pay for; the other tokens' shares wait in the pot for them", async () => {
    const w = await setupWallet(); // 1 coin of gas money
    const s = await techFuture20(w.id);
    app.chains.mock.accountRent = 2n * 10n ** 17n; // 0.2 coin per new token account: four fit in what the wallet can spare
    const legs = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    expect(legs.length).toBeLessThanOrEqual(4);
    expect(legs.length).toBeGreaterThan(0);
    const batch = app.store.listEvents({ type: "scheduler.batch", limit: 5 })[0]!;
    expect(batch.message).toMatch(/tokens wait for MOCK to open their accounts/);
    // Each buy is exactly its token's 5% (nothing moved to it from the tokens that wait); each waiting token keeps its 5% in the pot.
    for (const e of legs) expect(e.amountIn).toBe("190000");
    const waiting = TICKERS.map(tokenOf).filter((t) => !legs.some((l) => l.assetOut === t));
    const kept = app.store.openCredits(s.id).filter((c) => c.reservedFor !== null);
    expect(kept.map((c) => c.reservedFor).sort()).toEqual([...waiting].sort());
    expect(kept.every((c) => c.amount === "190000")).toBe(true);

    const nativeBefore = await app.chains.mock.getBalance(w.address, NATIVE);
    const done = await driveAll(legs);
    const bought = done.filter((e) => e.status === "confirmed");
    // The rent left the wallet as deposits in the new accounts; no buy failed for lack of coin.
    expect(nativeBefore - (await app.chains.mock.getBalance(w.address, NATIVE))).toBeGreaterThanOrEqual(BigInt(bought.length) * app.chains.mock.accountRent);
    expect(done.filter((e) => e.status === "failed")).toEqual([]);
    expect(books(s.id).orphaned).toBe(0n);

    // Coin arrives: the next batch opens the accounts of the tokens that waited and spends what was kept for them on them.
    app.chains.mock.injectDeposit(w.address, NATIVE, 10n * E18);
    await app.monitor.tick("mock");
    const next = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    expect(next).toHaveLength(20);
    for (const t of waiting) expect(next.find((e) => e.assetOut === t)!.amountIn).toBe("380000"); // its 5% now and the 5% kept
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toEqual([]);
    expect(books(s.id).unexplained).toBe(0n);
  });

  it("a pot too small for any account the wallet can open keeps accumulating, with the amounts in the reason", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    app.chains.mock.accountRent = 5n * E18; // more than the whole wallet
    const legs = await depositUsdt(w, DEPOSIT);
    expect(legs).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(
      /Waiting for MOCK: each token new to the wallet needs ~5 MOCK of account rent/,
    );
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([DEPOSIT.toString()]);
  });

  it("small buys go through when the fees allow them: 20 legs of $0.19 at a 1% fee limit", async () => {
    const w = await setupWallet();
    for (const ticker of TICKERS)
      app.store.db.prepare("UPDATE tokens SET asset_class = 'crypto', stock = NULL WHERE chain = 'mock' AND address = ?").run(tokenOf(ticker));
    const s = await techFuture20(w.id, { maxPriceImpactBps: 300 });
    const legs = await depositUsdt(w, DEPOSIT);
    expect(legs.filter((e) => e.kind === "auto_buy")).toHaveLength(20);
    const done = await driveAll(legs);
    expect(done.filter((e) => e.status === "confirmed")).toHaveLength(19); // all but INTUx
    const b = books(s.id);
    expect(b.spent + b.available).toBe(DEPOSIT);
  });

  it("a buy whose fee would be over the limit is never planned: the pot accumulates until one is worth it", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    app.chains.mock.feeDivisor = 1n; // ~$0.15 a buy: no $0.19 leg is within 1%
    expect(await depositUsdt(w, DEPOSIT)).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/^Accumulating: .* the smallest buy within the 1% fee limit is/);
  });
});

describe("readiness, the way the owner and an agent see it", () => {
  it("says per token what the next batch does and why, with the reference source, the funds available and reserved", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const done = await driveAll(await depositUsdt(w, DEPOSIT));
    const heldBack = done.filter((e) => e.status !== "confirmed").reduce((sum, e) => sum + BigInt(e.amountIn), 0n);

    const res = await call<import("@diversify/shared").StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`);
    expect(res.status).toBe(200);
    const of = (ticker: string) => res.body.assets.find((a) => a.token === tokenOf(ticker))!;
    expect(of("INTU")).toMatchObject({ state: "no_route", plannedUsd: null });
    expect(of("INTU").nextCheckAt).not.toBeNull();
    for (const t of NO_REFERENCE) expect(of(t).state).toBe("no_reference_price");
    for (const t of THIN) expect(of(t).state).toBe("low_liquidity");
    expect(of("AAPL").reference).toMatchObject({ priceUsd: 200, source: "xstocks", quoteTime: null });
    expect(of("AAPL").lastExecution).toMatchObject({ status: "confirmed" });
    // What was held back is kept for each token that couldn't be bought, and the pot says so.
    expect(of("INTU").kept).toEqual([{ asset: mUSD, amount: "190000" }]);
    expect(res.body.potReason).toMatch(/the pot's money is kept for .*INTUx/);
    expect(res.body.assets.filter((a) => a.state === "ready")).toEqual([]);
    expect(res.body.funds).toEqual([{ asset: mUSD, available: heldBack.toString(), reserved: "0" }]);
    // One line per reason, not one per token: what an owner reads first.
    const group = (state: string) => res.body.groups.find((g) => g.state === state);
    expect(group("no_route")).toMatchObject({ count: 1, symbols: ["INTUx"], kept: true, nextCheckAt: of("INTU").nextCheckAt });
    expect(group("low_liquidity")).toMatchObject({ count: THIN.size });
    expect(group("no_reference_price")).toMatchObject({ count: NO_REFERENCE.size });
    expect(res.body.groups.reduce((n, g) => n + g.count, 0)).toBe(res.body.assets.length);

    const providers = await call<import("@diversify/shared").ProviderStatus[]>("GET", "/api/diagnostics/providers");
    expect(providers.body.find((p) => p.id === "xstocks")).toMatchObject({ configured: true, state: "healthy" });
    expect(providers.body.find((p) => p.id === "pyth")).toMatchObject({ configured: false, state: "disabled" });
    const assets = await call<import("@diversify/shared").AssetStatus[]>("GET", "/api/diagnostics/assets");
    expect(assets.body.find((a) => a.asset === INTU)).toMatchObject({ symbol: "INTUx", state: "unavailable", reasonCode: "not_tradable" });
  });
});

describe("readiness states, one by one", () => {
  it("maps every hold, the session, the rent and the pot's own reason to its state", async () => {
    const { strategyReadiness } = await import("../src/engine/asset-readiness.ts");
    const w = await setupWallet();
    const s = app.store.getStrategy((await techFuture20(w.id, { enabled: false })).id)!;
    const health = app.executor.health;
    const hold = (ticker: string, code: string, cls: string) => health.recordFailure("mock", tokenOf(ticker), { code, class: cls as never, reason: code });
    hold("INTU", "not_tradable", "asset");
    hold("ORCL", "price_impact", "market");
    hold("NOW", "reference_diverged", "market");
    hold("IBM", "session_closed", "market");
    hold("CRM", "halted", "market");
    hold("ADBE", "unreachable", "infrastructure");
    const leg = (ticker: string, shareBps: number) => ({ token: tokenOf(ticker), shareBps, targetWeightBps: 500, currentWeightBps: null });
    const plan = {
      basketId: "b",
      configuration: "",
      basketItems: "[]",
      totalUsd: 2,
      feeEstimateUsd: 0,
      minLegUsd: 0.1,
      legs: [leg("AAPL", 5_000), leg("MSFT", 5_000)],
      pot: new Map(),
      credits: [],
      potUsd: null,
      owed: null,
      gasTopUp: null,
      cashKeptUsd: 0,
      waitForOpen: { at: new Date("2026-12-17T14:30:00Z"), tokens: new Set([tokenOf("MSFT")]) },
      setAside: [],
      rentNative: 0n,
      rentWaits: [tokenOf("NVDA")],
      held: [],
      reserved: new Map(),
    };
    const r = strategyReadiness(app.store, health, s, plan);
    const of = (ticker: string) => r.assets.find((a) => a.token === tokenOf(ticker))!;
    expect(of("INTU").state).toBe("no_route");
    expect(of("ORCL").state).toBe("low_liquidity");
    expect(of("NOW").state).toBe("no_reference_price");
    expect(of("IBM").state).toBe("awaiting_session");
    expect(of("CRM").state).toBe("deferred");
    expect(of("ADBE").state).toBe("infrastructure_error");
    expect(of("NVDA").state).toBe("needs_native");
    expect(of("AAPL")).toMatchObject({ state: "ready", plannedUsd: 1 });
    expect(of("MSFT")).toMatchObject({ state: "awaiting_session", plannedUsd: 1, nextCheckAt: "2026-12-17T14:30:00.000Z" });
    expect(of("TSLA").state).toBe("accumulating");

    const closed = strategyReadiness(app.store, health, s, "US market closed: the basket holds stocks, buying resumes 2026-12-17 14:30 UTC");
    expect(closed.assets.find((a) => a.token === tokenOf("TSLA"))!.state).toBe("awaiting_session");
    const small = strategyReadiness(app.store, health, s, "Accumulating: $0.05 in the pot");
    expect(small.potReason).toBe("Accumulating: $0.05 in the pot");
    expect(small.assets.find((a) => a.token === tokenOf("TSLA"))).toMatchObject({ state: "accumulating", reason: "Accumulating: $0.05 in the pot" });
  });
});

describe("reconciliation edge cases", () => {
  it("checks each wallet holds what its pots claim, and says when the balance can't be read", async () => {
    const { reconcile } = await import("../src/engine/reconcile.ts");
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "5000000", note: "From wallet balance" });
    app.chains.mock.injectDeposit(w.address, mUSD, 2_000_000n);
    const report = await reconcile(app.store, app.chains);
    expect(report.wallets).toEqual([{ walletId: w.id, chain: "mock", asset: mUSD, claimed: "5000000", balance: "2000000", shortfall: "3000000", error: null }]);
    expect(report.balanced).toBe(false);
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValueOnce(new Error("rpc down"));
    expect((await reconcile(app.store, app.chains)).wallets[0]).toMatchObject({ balance: null, shortfall: null, error: "rpc down" });
  });

  it("counts the stablecoin share a batch kept as cash, and leaves a repair alone once a buy runs again", async () => {
    const { repairOrphans } = await import("../src/engine/reconcile.ts");
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "1000000", note: "From wallet balance" });
    const pot = app.store.openCredits(s.id);
    app.store.consumeCredits(
      pot.map((c) => c.id),
      "b-cash",
    );
    app.store.insertBatch({
      id: "b-cash",
      strategyId: s.id,
      basketId: null,
      totalUsd: 1,
      plan: {
        legs: [
          { token: "cash", shareBps: 4_000, targetWeightBps: 4_000 },
          { token: INTU, shareBps: 6_000, targetWeightBps: 6_000 },
        ],
        pot: { [mUSD]: "1000000" },
      },
    });
    const lost = app.store.insertExecution({
      kind: "auto_buy",
      mode: "live",
      status: "failed",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      batchId: "b-cash",
      assetIn: mUSD,
      assetOut: INTU,
      amountIn: "600000",
      toAddress: null,
    })!;
    const r = reconcileStrategy(app.store, s.id)!;
    expect(r.assets.find((a) => a.asset === mUSD)).toMatchObject({ deposited: "1000000", cashKept: "400000", orphaned: "600000", unexplained: "0" });
    // Between the dry run and the repair the buy was retried: it is left alone.
    app.store.updateExecution(lost.id, { status: "pending" });
    const res = repairOrphans(app.store, null, { dryRun: false, only: [lost.id] });
    expect(res.applied).toBe(0);
  });

  it("settles nothing that isn't pot money, belongs to a deleted strategy, or has a swap that landed unconfirmed", async () => {
    const { settleUnspent, spendState } = await import("../src/engine/settlement.ts");
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    const base = {
      mode: "live" as const,
      status: "failed" as const,
      chain: "mock" as const,
      walletId: w.id,
      depositId: null,
      parentId: null,
      assetIn: mUSD,
      assetOut: INTU,
      amountIn: "1000",
      toAddress: null,
    };
    const manual = app.store.insertExecution({ ...base, kind: "manual_buy", strategyId: null })!;
    expect(settleUnspent(app.store, manual, "x")).toEqual({ returned: 0n, held: "not pot money" });
    const landed = app.store.insertExecution({ ...base, kind: "auto_buy", strategyId: s.id })!;
    const withSwap = app.store.updateExecution(landed.id, { txs: [{ label: "swap", state: "confirmed", signed: { hash: "0x1", raw: "", validity: {} } }] });
    expect(spendState(withSwap).kind).toBe("uncertain");
    expect(settleUnspent(app.store, withSwap, "x").returned).toBe(0n);
    app.store.deleteStrategy(s.id);
    expect(settleUnspent(app.store, { ...landed, strategyId: s.id }, "x")).toEqual({ returned: 0n, held: "the strategy was deleted" });
  });
});

describe("a swap given up as expired (Codex review: an RPC's 'expired' is not a proof)", () => {
  it("keeps the money out of the pot until the owner verifies the swap never landed, then repairs it once", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "500000", note: "From wallet balance" });
    const pot = app.store.openCredits(s.id);
    app.store.consumeCredits(
      pot.map((c) => c.id),
      "b-exp",
    );
    app.store.insertBatch({ id: "b-exp", strategyId: s.id, basketId: null, totalUsd: 0.5, plan: { legs: [], pot: { [mUSD]: "500000" } } });
    const leg = app.store.insertExecution({
      kind: "auto_buy",
      mode: "live",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      batchId: "b-exp",
      assetIn: mUSD,
      assetOut: tokenOf("AAPL"),
      amountIn: "500000",
      toAddress: null,
    })!;
    const { settleUnspent } = await import("../src/engine/settlement.ts");
    const expired = app.store.updateExecution(leg.id, {
      status: "failed",
      error: "Transaction expired before inclusion (max attempts reached)",
      txs: [{ label: "swap", state: "expired", signed: { hash: "0xdead", raw: "", validity: {} } }],
    });
    // The executor's final move gives nothing back: the swap might have landed on a node that answered "no such signature".
    expect(settleUnspent(app.store, expired, "expired")).toMatchObject({ returned: 0n });
    const r = reconcileStrategy(app.store, s.id)!;
    expect(r.uncertain.map((u) => u.executionId)).toEqual([leg.id]);
    expect(r.orphans).toEqual([]);

    const plan = await call<RepairResult>("GET", "/api/diagnostics/reconciliation/repair-plan");
    expect(plan.body.items).toEqual([]);
    expect(plan.body.skipped).toEqual([
      { executionId: leg.id, reason: expect.stringMatching(/verify on an explorer that it never landed; then repair it with expiredVerified/) },
    ]);
    const unverified = await call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", { executionIds: [leg.id], confirm: REPAIR_CONFIRMATION });
    expect(unverified.body.applied).toBe(0);
    const verified = await call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", {
      executionIds: [leg.id],
      expiredVerified: [leg.id],
      confirm: REPAIR_CONFIRMATION,
    });
    expect(verified.body).toMatchObject({ applied: 1, items: [{ executionId: leg.id, amount: "500000" }] });
    const again = await call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", {
      executionIds: [leg.id],
      expiredVerified: [leg.id],
      confirm: REPAIR_CONFIRMATION,
    });
    expect(again.body.applied).toBe(0);
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual(["500000"]);
  });
});

describe("a locked vault", () => {
  it("plans nothing it couldn't sign, keeps a planned buy waiting without attempts or quotes, and goes on once unlocked", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id);
    const planned = (await depositUsdt(w, DEPOSIT)).find((e) => e.assetOut === tokenOf("AAPL"))!;
    app.vault.lock();
    // A new deposit is not planned: the money stays in the pot, nothing queues up.
    expect(await depositUsdt(w, 1_000_000n)).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/The vault is locked/);
    // A buy planned before waits: no quote, no attempt used, checked again in a minute.
    const calls = quoteCalls.length;
    for (let i = 0; i < 5; i++) {
      app.store.updateExecution(planned.id, { nextAttemptAt: 0 });
      await app.executor.drive(planned.id, 1);
    }
    expect(app.store.getExecution(planned.id)).toMatchObject({ status: "pending", attempts: 0, error: expect.stringMatching(/vault to be unlocked/) });
    expect(quoteCalls.length).toBe(calls);
    await app.vault.unlock(PASSWORD);
    app.store.updateExecution(planned.id, { nextAttemptAt: 0 });
    expect((await app.executor.drive(planned.id)).status).toBe("confirmed");
  });
});

describe("one-time run of Tech Future 20: preflight, plan, confirm, execute, report", () => {
  type R = import("@diversify/shared").Run;
  /** A switched-off Tech Future 20 and 3.80 USDT on its wallet that no pot claims. */
  async function offStrategyWithBalance() {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock"); // seen as a deposit, credited to no pot: the strategy is off
    return { w, s };
  }
  const prepare = (strategyId: string, amount: string = DEPOSIT.toString()) =>
    call<R & { error?: string; nextAction?: string }>("POST", "/api/runs", { strategyId, asset: mUSD, amount });

  it("buys every token that can be bought at its weight, keeps the rest for later, and reports each buy and what went back", async () => {
    const { w, s } = await offStrategyWithBalance();
    const pre = await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`);
    expect(pre.status).toBe(200);
    expect(pre.body).toMatchObject({ tradingMode: "paper", signs: true, killSwitch: false, vaultUnlocked: true, blockers: [] });
    expect(pre.body.funding.find((f) => f.asset === mUSD)).toMatchObject({ available: DEPOSIT.toString() });

    const planned = await prepare(s.id);
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    const run = planned.body;
    expect(run).toMatchObject({ status: "planned", bounds: { asset: mUSD, amount: DEPOSIT.toString(), mode: "paper" } });
    expect(run.legs).toHaveLength(20);
    expect(run.legs.every((l) => l.amountIn === "190000")).toBe(true); // 5% each: the target weights
    expect(run.legs.find((l) => l.token === INTU)!.reason).toMatch(/no quote now: .*TOKEN_NOT_TRADABLE|not tradable/);
    expect(run.bounds.tokens).toHaveLength(20);
    expect(run.bounds.maxFeesUsd).toBeGreaterThan(run.feeEstimateUsd!);
    // Planning moves nothing: no credit, no execution.
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);

    expect((await call("POST", `/api/runs/${run.id}/execute`)).status).toBe(409); // not confirmed yet
    const wrong = await call<{ error: string; nextAction: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: "0".repeat(64) });
    expect(wrong).toMatchObject({ status: 409, body: { error: "plan_mismatch", nextAction: expect.any(String) } });
    expect((await call<R>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash })).body.status).toBe("confirmed");
    const started = await call<R>("POST", `/api/runs/${run.id}/execute`);
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("executing");
    const again = await call<R>("POST", `/api/runs/${run.id}/execute`);
    expect(again.body.batchId).toBe(started.body.batchId); // a second execute starts nothing new
    const legs = app.store.batchExecutions(started.body.batchId!);
    expect(legs).toHaveLength(20);
    await driveAll(legs);

    const done = (await call<R>("GET", `/api/runs/${run.id}`)).body;
    expect(done.status).toBe("done");
    expect(done.report).toMatchObject({
      done: true,
      confirmed: 15,
      spent: (15n * 190_000n).toString(),
      returnedToPot: (5n * 190_000n).toString(),
      inFlight: "0",
    });
    for (const l of done.report!.legs.filter((x) => x.status === "confirmed")) expect(l.txHash).toMatch(/^0x/);
    expect(done.report!.legs.find((l) => l.token === INTU)!.error).toMatch(/not tradable/);
    // The strategy stayed off; what couldn't be bought waits in its pot, each part kept for its token.
    expect(app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true);
    // The books and the chain agree: the wallet holds exactly what the pot still claims.
    const { reconcile } = await import("../src/engine/reconcile.ts");
    const rec = await reconcile(app.store, app.chains);
    expect(rec.strategies.find((x) => x.strategyId === s.id)).toMatchObject({ balanced: true });
    expect(rec.wallets.find((x) => x.walletId === w.id && x.asset === mUSD)).toMatchObject({ claimed: "950000", balance: "950000", shortfall: "0" });
  });

  it("turned on after a run took its deposit from the balance, it doesn't credit that deposit again; a later one it does", async () => {
    const { w, s } = await offStrategyWithBalance();
    app.chains.mock.injectDeposit(w.address, mUSD, 1_500_000n); // a second one, which the run leaves on the wallet
    await app.monitor.tick("mock");
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect((await call("POST", `/api/runs/${run.id}/execute`)).status).toBe(200);
    const credited = () =>
      (
        app.store.db.prepare("SELECT amount FROM credits WHERE strategy_id = ? AND (deposit_id IS NOT NULL OR id LIKE 'run-%')").all(s.id) as {
          amount: string;
        }[]
      )
        .map((c) => BigInt(c.amount))
        .reduce((a, b) => a + b, 0n);
    expect(credited()).toBe(DEPOSIT);
    await new Promise((r) => setTimeout(r, 5));
    app.chains.mock.injectDeposit(w.address, mUSD, 2_000_000n);
    await app.monitor.tick("mock");
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } })).statusCode).toBe(200);
    expect(credited()).toBe(DEPOSIT + 2_000_000n);
    expect(app.store.listEvents({ type: "strategies", limit: 20 }).map((e) => e.message)).toContainEqual(
      expect.stringMatching(/could not pick up 2 earlier deposits in full: that money was used since, or can't be read now\. Use 'Use wallet balance'/),
    );
    // What is left of them is listed for the owner until they use it.
    const left = async () => (await app.books.tick()).stuck.filter((x) => x.reason === "deposits_left").map((x) => [x.walletId, x.asset, x.amount, x.action]);
    expect(await left()).toEqual([[w.id, mUSD, "1500000", "dismiss"]]);
    expect((await call("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: "max", runNow: false })).status).toBe(200);
    expect(await left()).toEqual([]);
  });

  /** A confirmed run whose execution waits in its planning until `go`. */
  async function runHeldInPlanning() {
    const { w, s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const real = app.scheduler.planRun.bind(app.scheduler);
    const planning = vi.spyOn(app.scheduler, "planRun").mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    const executed = call<{ error?: string }>("POST", `/api/runs/${run.id}/execute`);
    await vi.waitFor(() => expect(planning).toHaveBeenCalled());
    return { w, s, run, executed, go };
  }
  const allCredits = () =>
    (
      app.store.db.prepare("SELECT amount FROM credits WHERE simulated = 0 AND (deposit_id IS NOT NULL OR id LIKE 'run-%')").all() as { amount: string }[]
    ).reduce((a, c) => a + BigInt(c.amount), 0n);

  it("a strategy turned on while its run is being planned doesn't credit the deposit the run is about to take", async () => {
    const { s, executed, go } = await runHeldInPlanning();
    const on = server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } }).then((r) => r);
    await vi.waitFor(() => expect(app.store.getStrategy(s.id)!.enabled).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    go();
    expect((await executed).status).toBe(200);
    expect((await on).statusCode).toBe(200);
    expect(allCredits()).toBe(DEPOSIT);
  });

  it("money claimed while the run is being planned is not taken again: nothing is credited, and the run can be tried once more", async () => {
    const { w, s, run, executed, go } = await runHeldInPlanning();
    app.store.addCredit({ id: "other", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "Someone else's" });
    go();
    expect(await executed).toMatchObject({ status: 409, body: { error: "balance_changed" } });
    expect(allCredits()).toBe(0n);
    expect((await call<R>("GET", `/api/runs/${run.id}`)).body.status).toBe("confirmed");
  });

  it("refuses to execute what changed materially since the confirmation, and asks for a new plan", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    app.chains.mock.feeDivisor = 10n; // fees ×100 since the plan
    const res = await call<{ error: string; message: string; nextAction: string }>("POST", `/api/runs/${run.id}/execute`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "plan_changed", nextAction: expect.stringMatching(/prepare_run/) });
    expect(res.body.message).toMatch(/network fees are now|fee limit|smallest buy/);
    expect((await call<R>("GET", `/api/runs/${run.id}`)).body.status).toBe("superseded");
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("a basket or strategy edit after the confirmation is a different plan: refused, nothing bought (Codex review)", async () => {
    const { s } = await offStrategyWithBalance();
    const basketId = (s.allocation as { basketId: string }).basketId;
    const first = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${first.id}/confirm`, { planHash: first.planHash });
    // Same tokens, other weights: the confirmed tokens would get other amounts.
    const items = TICKERS.map((t, i) => ({ token: tokenOf(t), weightBps: i === 0 ? 500 + 19 * 25 : 475 }));
    expect(
      (await server.inject({ method: "PUT", url: `/api/baskets/${basketId}`, payload: { name: "Tech Future 20", chain: "mock", items } })).statusCode,
    ).toBe(200);
    const res = await call<{ error: string; message: string }>("POST", `/api/runs/${first.id}/execute`);
    expect(res.body).toMatchObject({ error: "plan_changed", message: expect.stringMatching(/basket changed|would now get/) });

    const second = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${second.id}/confirm`, { planHash: second.planHash });
    const { allocation, ...rest } = app.store.getStrategy(s.id)!;
    const put = await server.inject({
      method: "PUT",
      url: `/api/strategies/${s.id}`,
      payload: { ...rest, allocation, slippageBps: 300, enabled: false, walletId: rest.walletId } as object,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await call<{ error: string; message: string }>("POST", `/api/runs/${second.id}/execute`)).body).toMatchObject({
      error: "plan_changed",
      message: expect.stringMatching(/settings changed/),
    });
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);
  });

  it("two executes at once start one batch, and the run's buys keep the mode they were confirmed in", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    const [a, b] = await Promise.all([call<R>("POST", `/api/runs/${run.id}/execute`), call<R>("POST", `/api/runs/${run.id}/execute`)]);
    expect(a.body.batchId).toBe(b.body.batchId);
    const legs = app.store.listExecutions({ kind: "auto_buy", limit: 100, offset: 0 }).items;
    expect(legs).toHaveLength(20);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ? AND note LIKE 'One-time run%'").get(s.id)).toEqual({ n: 1 });
    for (const e of legs) expect(app.store.getExecution(e.id)!.params).toMatchObject({ runId: run.id, runMode: "paper" });
  });

  it("a plan expires: no confirmation or execution after ten minutes", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const res = await call<{ error: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect(res).toMatchObject({ status: 409, body: { error: "run_expired" } });
  });

  it("a live plan needs the owner's acknowledgement that real funds move", async () => {
    const { s } = await offStrategyWithBalance();
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    const run = (await prepare(s.id)).body;
    expect(run.bounds.mode).toBe("live");
    const res = await call<{ error: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect(res).toMatchObject({ status: 409, body: { error: "live_not_acknowledged" } });
    expect((await call<R>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash, acknowledgeLive: true })).body.status).toBe("confirmed");
    // Switched back to paper before it ran: the confirmation was for live, so it needs a new plan.
    app.store.updateSettings({ tradingMode: "paper" });
    expect((await call<{ error: string }>("POST", `/api/runs/${run.id}/execute`)).body.error).toBe("plan_changed");
  });

  it("says what blocks a run and what to do: a locked vault, the emergency stop, an RPC that can't read balances", async () => {
    const { s } = await offStrategyWithBalance();
    app.vault.lock();
    const locked = await prepare(s.id);
    expect(locked).toMatchObject({ status: 409, body: { error: "vault_locked", nextAction: expect.stringMatching(/unlocks the vault/) } });
    await app.vault.unlock(PASSWORD);
    app.store.updateSettings({ killSwitch: true });
    expect((await prepare(s.id)).body).toMatchObject({ error: "kill_switch", nextAction: expect.any(String) });
    app.store.updateSettings({ killSwitch: false });
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValue(new Error("fetch failed: ECONNRESET at https://rpc.example/?api-key=SECRET"));
    const down = await prepare(s.id);
    expect(down).toMatchObject({ status: 503, body: { error: "balances_unavailable", nextAction: expect.stringMatching(/Retry/) } });
    expect(JSON.stringify(down.body)).not.toContain("SECRET");
  });

  it("survives a restart in the middle of the run: the buys go on, the report is the same", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    const batchId = (await call<R>("POST", `/api/runs/${run.id}/execute`)).body.batchId!;
    const legs = app.store.batchExecutions(batchId);
    await driveAll(legs.slice(0, 7)); // part of it, then the server stops
    const { Executor } = await import("../src/engine/executor.ts");
    const restarted = new Executor({
      store: app.store,
      chains: app.chains,
      vault: app.vault,
      bus: app.bus,
      prices: app.prices,
      catalog: app.catalog,
      config: app.config,
      health: app.executor.health,
    });
    restarted.recover();
    for (const e of legs.slice(7)) await restarted.drive(e.id);
    const done = (await call<R>("GET", `/api/runs/${run.id}`)).body;
    expect(done.report).toMatchObject({ done: true, confirmed: 15 });
    expect(BigInt(done.report!.spent) + BigInt(done.report!.returnedToPot)).toBe(DEPOSIT);
    expect(books(s.id).orphaned).toBe(0n);
  });

  it("an API key with the read scope can preflight and read runs, never prepare, confirm or execute one", async () => {
    const { s } = await offStrategyWithBalance();
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "reader", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("GET", `/api/strategies/${s.id}/preflight`, undefined, auth)).status).toBe(200);
    expect((await call("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: "max" }, auth)).status).toBe(403);
  });
});

describe("the closed stock market, by the strategy's explicit policy", () => {
  const SATURDAY = new Date("2026-12-19T15:00:00Z");
  const FRIDAY_SESSION = Date.parse("2026-12-18T20:55:00Z"); // 15:55 in New York, just before the close
  /** Each token's last price from Friday's session, as the service keeps it. */
  const fridayCloses = () => {
    for (const t of TICKERS) {
      app.store.setKv(`refprice:mock:${tokenOf(t)}`, { priceUsd: 200, source: "xstocks", quoteTime: null, fetchedAt: FRIDAY_SESSION, confidencePct: null });
    }
  };

  it("'wait' (the default): on Saturday stock buys wait for the next priced session (Sunday's overnight, 20:00 New York), their money kept for them", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxPriceImpactBps: 300 }); // tradingHours "any", closedMarket "wait"
    fridayCloses();
    vi.setSystemTime(SATURDAY);
    const done = await driveAll((await depositUsdt(w, DEPOSIT)).filter((e) => e.assetOut === tokenOf("AAPL")));
    expect(done[0]!.error).toMatch(/the US market is closed and the last close is not a current price/);
    // The issuer prices the share 24/5: its overnight quote (counted while it moves) is the first current price after the weekend.
    expect(app.store.getAssetStatus("mock", tokenOf("AAPL"))!.nextCheckAt).toBe(Date.parse("2026-12-21T01:00:00Z"));
    expect(app.store.openCredits(s.id).find((c) => c.reservedFor === tokenOf("AAPL"))?.amount).toBe("190000");
  });

  it("'last_close': on Saturday the premium is checked against Friday's close, and the buy goes through", async () => {
    const w = await setupWallet();
    await techFuture20(w.id, { maxPriceImpactBps: 300, stockRules: { tradingHours: "any", maxPremiumPct: 1, closedMarket: "last_close" } });
    fridayCloses();
    vi.setSystemTime(SATURDAY);
    const [aapl] = await driveAll((await depositUsdt(w, DEPOSIT)).filter((e) => e.assetOut === tokenOf("AAPL")));
    expect(aapl!.status, aapl!.error ?? "").toBe("confirmed");
    expect(aapl!.params.reference).toMatchObject({ priceUsd: 200, source: "last_close:xstocks" });
    expect((aapl!.params.reference as { premiumPct: number }).premiumPct).toBeLessThanOrEqual(1);
  });
});

describe("preview and executor share their checks", () => {
  it("what preview_batch says each buy will do is what the executor then does, with every cost in the chain's coin", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.chains.mock.accountRent = 2n * 10n ** 15n; // 0.002 coin per new token account (refundable)
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    const res = await call<import("zod").infer<typeof import("@diversify/shared").BatchPreview>>("POST", `/api/strategies/${s.id}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const leg = (t: string) => res.body.legs.find((l) => l.assetOut === tokenOf(t))!;
    expect(res.body.legs).toHaveLength(20);
    expect(leg("AAPL").check).toEqual({ ok: true, code: null, reason: null });
    expect(leg("INTU").check).toMatchObject({ ok: false, code: "no_quote" });
    for (const t of NO_REFERENCE) expect(leg(t).check).toMatchObject({ ok: false, code: "no_reference_price" });
    for (const t of THIN) expect(leg(t).check).toMatchObject({ ok: false, code: "price_impact" });
    // Costs: fees spent (base + priority where the chain splits them) apart from rent locked in 20 new accounts.
    expect(res.body.costs).toMatchObject({ swaps: 20, newAccounts: 20, rentNative: (20n * 2n * 10n ** 15n).toString(), nativeShortfall: "0" });
    expect(BigInt(res.body.costs!.networkFeeNative)).toBeGreaterThan(0n);

    // The executor agrees, buy by buy.
    await app.store.setStrategyEnabled(s.id, true);
    await app.scheduler.run(app.store.getStrategy(s.id)!, "owner");
    const done = await driveAll(app.store.listExecutions({ kind: "auto_buy", limit: 50, offset: 0 }).items.map((e) => app.store.getExecution(e.id)!));
    for (const l of res.body.legs) {
      const e = done.find((x) => x.assetOut === l.assetOut)!;
      expect(e.status === "confirmed", `${l.symbolOut}: preview ${JSON.stringify(l.check)}, executor ${e.status} ${e.error}`).toBe(l.check!.ok);
    }
  });
});

describe("preflight: how many tokens one batch can buy, and the books against the chain", () => {
  it("says the strategy's setting limits the batch to 4 of 20 tokens when the fees would allow all 20", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false, maxAssetsPerBuy: 4 });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock");
    const pre = (await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`)).body;
    expect(pre.allocation).toMatchObject({ basketTokens: 20, maxAssetsPerBuy: 4, feasibleTokens: 20, limitedBy: "setting" });
    expect(pre.allocation!.forUsd).toBeCloseTo(3.8, 6);
    expect(pre.allocation!.note).toMatch(/maxAssetsPerBuy 4 limits each batch to 4 of the basket's 20 tokens; the fee limit would allow 20/);
  });

  it("blocks with pot_exceeds_balance when the pots claim more than the wallet holds", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    // The wallet holds nothing of it: the money left some other way.
    const pre = (await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`)).body;
    expect(pre.blockers.find((b) => b.code === "pot_exceeds_balance")).toMatchObject({ nextAction: expect.stringMatching(/get_reconciliation/) });
  });
});

describe("tokenized stocks on a weekend: the protection holds, preview and executor agree", () => {
  it("with no current reference price, every stock leg is shown and treated as waiting for the session, its money kept", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false, maxPriceImpactBps: 300 }); // trading hours "any", closedMarket "wait"
    vi.setSystemTime(new Date("2026-12-19T15:00:00Z")); // Saturday
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    const preview = (await call<import("zod").infer<typeof import("@diversify/shared").BatchPreview>>("POST", `/api/strategies/${s.id}/preview`)).body;
    const quoted = preview.legs.filter((l) => l.assetOut !== INTU);
    expect(quoted.every((l) => l.check?.ok === false && l.check.code === "session_closed")).toBe(true);
    await app.store.setStrategyEnabled(s.id, true);
    await app.scheduler.run(app.store.getStrategy(s.id)!, "owner");
    const done = await driveAll(app.store.listExecutions({ kind: "auto_buy", limit: 50, offset: 0 }).items.map((e) => app.store.getExecution(e.id)!));
    expect(done.filter((e) => e.status === "confirmed")).toEqual([]); // nothing bought without a current share price
    expect(books(s.id).available).toBe(DEPOSIT); // every unit still there, kept for its token
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true);
  });
});

describe("tradability: buy and sell quotes at sizes, never TVL", () => {
  type Op = import("@diversify/shared").Operation;
  type T = import("@diversify/shared").Tradability;
  async function assess(tokens: string[], sizesUsd?: number[], headers?: Record<string, string>): Promise<T[]> {
    const started = await call<Op>("POST", "/api/tradability", { chain: "mock", tokens, ...(sizesUsd ? { sizesUsd } : {}) }, headers);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    for (let i = 0; i < 200; i++) {
      const op = (await call<Op>("GET", `/api/operations/${started.body.id}`, undefined, headers)).body;
      if (op.status !== "running") {
        expect(op.status, op.error ?? "").toBe("done");
        return op.result as T[];
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("operation did not finish");
  }

  it("tells a tradable token, a thin pool, a missing route and a reference problem apart, at each size", async () => {
    const [aapl, orcl, intu, now] = await assess([tokenOf("AAPL"), tokenOf("ORCL"), INTU, tokenOf("NOW")], [1, 10, 100]);
    expect(aapl!.sizes.map((s) => s.status)).toEqual(["TRADABLE", "TRADABLE", "TRADABLE"]);
    expect(aapl!.sizes[0]!.sell).toMatchObject({ executable: true });
    expect(aapl!.sizes[0]!.roundTripCostPct).toBeGreaterThan(0); // two pool fees: in and out
    expect(aapl!.maxTradableUsd).toBe(100);
    expect(orcl!.sizes.every((s) => s.status === "EXCESSIVE_PRICE_IMPACT")).toBe(true); // a $10 pool
    expect(intu!.sizes[0]).toMatchObject({ status: "NO_BUY_ROUTE", buy: null });
    expect(now!.sizes[0]).toMatchObject({ status: "REFERENCE_PRICE_UNAVAILABLE", reason: expect.stringMatching(/reference/) });
    // Kept: the last assessment of a token, with its time.
    expect((await call<T>("GET", `/api/tradability/mock/${tokenOf("AAPL")}`)).body.checkedAt).toBe(aapl!.checkedAt);
  });

  it("a token that can be bought but not sold back is NO_SELL_ROUTE, and a failing venue is PROVIDER_UNAVAILABLE, not 'no liquidity'", async () => {
    const real = (await import("../src/chains/mock/driver.ts")).MockDriver.prototype.quote;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      if (req.assetIn === tokenOf("MSFT")) throw new JupiterError("Jupiter quote failed (HTTP 400): no routes", 400, "NO_ROUTES_FOUND");
      if (req.assetOut === tokenOf("TSLA")) throw new JupiterError("Jupiter rate limit reached (HTTP 429)", 429, null);
      return real.call(app.chains.mock, req);
    });
    const [msft, tsla] = await assess([tokenOf("MSFT"), tokenOf("TSLA")], [1]);
    expect(msft!.sizes[0]).toMatchObject({ status: "NO_SELL_ROUTE", buy: { executable: true }, sell: null });
    expect(tsla!.sizes[0]).toMatchObject({ status: "PROVIDER_UNAVAILABLE" });
  });

  it("an address not in the catalog is refused, never imported", async () => {
    const res = await call<{ error: string }>("POST", "/api/tradability", { chain: "mock", tokens: ["0x00000000000000000000000000000000000dead1"] });
    expect(res.body).toMatchObject({ error: "not_in_catalog" });
  });

  it("an assessment is bounded: too many token sizes at once are refused with what to do instead", async () => {
    const res = await call<{ error: string; nextAction: string }>("POST", "/api/tradability", {
      chain: "mock",
      tokens: TICKERS.map(tokenOf),
      sizesUsd: [1, 10, 100, 1000],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "too_large", nextAction: expect.stringMatching(/Split/) });
  });

  it("on a weekend a stock's quotes exist but the market is closed for a strategy that needs a current share price", async () => {
    vi.setSystemTime(new Date("2026-12-19T15:00:00Z"));
    const [aapl] = await assess([tokenOf("AAPL")], [1]);
    expect(aapl!.sizes[0]).toMatchObject({ status: "MARKET_CLOSED", buy: { executable: true } });
  });

  it("a basket is assessed with each token at its share of an amount, and a read-only key may do it", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "analyst", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    const basketId = (s.allocation as { basketId: string }).basketId;
    const started = await call<Op>("POST", `/api/baskets/${basketId}/tradability`, { amountUsd: 3.8 }, auth);
    expect(started.status).toBe(200);
    let op = started.body;
    for (let i = 0; i < 400 && op.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      op = (await call<Op>("GET", `/api/operations/${op.id}`, undefined, auth)).body;
    }
    const result = op.result as T[];
    expect(result).toHaveLength(20);
    expect(result.every((t) => t.sizes[0]!.usd === 0.19)).toBe(true);
    expect(op.progress).toEqual({ done: 20, total: 20 });
  });

  it("groups the representations of one share across issuers, each with its own assessment", async () => {
    // A second issuer's token of the same share (an Ondo-style representation).
    registerMockToken({ address: "0x0000000000000000000000000000000000000aa1", symbol: "AAPLon", name: "Apple (Ondo Tokenized)", decimals: 8, priceUsd: 200 });
    await app.catalog.ensure("mock", "0x0000000000000000000000000000000000000aa1");
    app.store.setTokenStock("mock", "0x0000000000000000000000000000000000000aa1", {
      provider: "ondo",
      ticker: "AAPL",
      isin: "US0378331005",
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
    await assess([tokenOf("AAPL")], [1]);
    const groups = (
      await call<{ underlying: string; isin: string | null; representations: { symbol: string; provider: string; tradability: unknown }[] }[]>(
        "GET",
        "/api/assets/representations?query=AAPL",
      )
    ).body;
    const aapl = groups.find((g) => g.underlying === "AAPL")!;
    expect(aapl.isin).toBe("US0378331005");
    expect(aapl.representations.map((r) => `${r.symbol}/${r.provider}`).sort()).toEqual(["AAPLon/ondo", "AAPLx/xstocks"]);
    expect(aapl.representations.find((r) => r.symbol === "AAPLx")!.tradability).toMatchObject({ status: "TRADABLE" });
    expect(aapl.representations.find((r) => r.symbol === "AAPLon")!.tradability).toBeNull(); // not assumed equal to AAPLx
  });
});

describe("replanning after the strategy changes (Tech Future 20 → Liquid 12, 3.80 USDT kept for four tokens)", () => {
  type PlanState = import("@diversify/shared").StrategyPlanState;
  type Preview = import("zod").infer<typeof import("@diversify/shared").BatchPreview>;
  const SATURDAY_NOON = new Date("2026-12-19T15:00:00Z");
  const MONDAY_OPEN = new Date("2026-12-21T15:00:00Z");

  async function put<T>(url: string, body: unknown): Promise<{ status: number; body: T }> {
    const res = await server.inject({ method: "PUT", url, payload: body as object });
    return { status: res.statusCode, body: res.json() as T };
  }
  const inputOf = (s: Strategy) => {
    const { id: _i, lifecycle: _l, closedAt: _c, state: _s, chain: _ch, createdAt: _ca, updatedAt: _u, rebalance: _r, ...input } = s;
    return input;
  };
  const pot = (id: string) => app.store.openCredits(id).reduce((sum, c) => sum + BigInt(c.amount), 0n);

  /** Wednesday: a batch of four buys; Saturday: each is deferred (no current share price) and its money kept for its token. */
  async function keptForFour() {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const legs = await depositUsdt(w, DEPOSIT);
    expect(legs.filter((e) => e.kind === "auto_buy")).toHaveLength(4);
    vi.setSystemTime(SATURDAY_NOON);
    await driveAll(legs);
    const kept = app.store.openCredits(s.id);
    expect(kept.every((c) => c.reservedFor !== null)).toBe(true);
    expect(pot(s.id)).toBe(DEPOSIT);
    const four = [...new Set(kept.map((c) => c.reservedFor!))];
    expect(four).toHaveLength(4);
    return { w, s, four };
  }

  /** Liquid 12: the four kept tokens and eight others that can be bought. */
  async function liquid12(four: string[]): Promise<string> {
    const others = TICKERS.map(tokenOf).filter((t) => !four.includes(t) && t !== INTU && ![...NO_REFERENCE, ...THIN].map(tokenOf).includes(t));
    const items = [...four, ...others.slice(0, 8)].map((token, i) => ({ token, weightBps: i < 4 ? 834 : 833 }));
    const res = await call<{ id: string }>("POST", "/api/baskets", { name: "Solana xStocks | Liquid 12", chain: "mock", items });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.id;
  }

  it("the original problem: after the basket change the money is free again, the preview plans the new basket, nothing is bought", async () => {
    const { s, four } = await keptForFour();
    const before = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(before).toMatchObject({ configurationVersion: 1, reservedUsd: 3.8, availableUsd: 0, requiresReplanning: false });

    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: false } })).statusCode).toBe(200);
    const basketId = await liquid12(four);
    const executionsBefore = app.store.listExecutions({ limit: 1000, offset: 0 }).total;
    const creditsBefore = app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id);
    const edited = await put<Strategy>(`/api/strategies/${s.id}`, {
      ...inputOf(s),
      enabled: false,
      allocation: { mode: "basket", basketId },
      maxAssetsPerBuy: "auto",
      stockRules: { tradingHours: "market_hours", maxPremiumPct: 2 },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    // The reservations of the old plan are released, not re-credited: same rows, same total, nothing new.
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(pot(s.id)).toBe(DEPOSIT);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id)).toEqual(creditsBefore);
    expect(edited.body.state.waitingReason).toBeNull(); // the old "kept for MSFTx, ..." is gone

    const state = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(state).toMatchObject({
      configurationVersion: 2,
      totalUsd: 3.8,
      availableUsd: 3.8,
      reservedUsd: 0,
      pendingSettlementUsd: 0,
      stalePlans: 0,
      requiresReplanning: false,
      canExecuteNow: false,
      nextAction: "WAIT_FOR_MARKET",
    });
    expect(state.blockingReasons).toEqual(expect.arrayContaining(["MARKET_CLOSED", "STRATEGY_DISABLED"]));
    // Monday 9:30 New York (the scheduler checks on a 15-minute grid from now).
    const open = Date.parse(state.nextCheckAt!) - (MONDAY_OPEN.getTime() - 30 * 60_000);
    expect(open >= 0 && open < 15 * 60_000).toBe(true);

    // The preview is a plan of the new basket with why it waits, not a 409.
    const preview = await call<Preview>("POST", `/api/strategies/${s.id}/preview`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ basketId, status: "waiting", configurationVersion: 2 });
    expect(preview.body.legs).toHaveLength(12);
    expect(preview.body.legs.reduce((sum, l) => sum + BigInt(l.amountIn), 0n)).toBe(DEPOSIT);
    expect(preview.body.blockingReasons).toContain("MARKET_CLOSED");
    // Nothing was bought or planned for real, and the books still balance.
    expect(app.store.listExecutions({ limit: 1000, offset: 0 }).total).toBe(executionsBefore);
    expect(books(s.id).report.balanced).toBe(true);

    // Monday, in the session: switched on, the next batch spends the pot on the new basket.
    vi.setSystemTime(MONDAY_OPEN);
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } })).statusCode).toBe(200);
    await app.scheduler.tick();
    const batch = app.store.db.prepare("SELECT basket_id, plan FROM batches WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1").get(s.id) as {
      basket_id: string;
      plan: string;
    };
    expect(batch.basket_id).toBe(basketId);
    expect(JSON.parse(batch.plan).legs).toHaveLength(12);
    expect(pot(s.id)).toBe(0n);
  });

  it("finds the same stale reservations in data written by an older version (batches without a fingerprint), dry run first", async () => {
    const { s, four } = await keptForFour();
    app.store.db.exec("UPDATE batches SET plan = json_remove(plan, '$.configFingerprint')");
    const basketId = await liquid12(four);
    // Changed underneath the API, as an older version would have left it: nothing was replanned yet.
    app.store.saveStrategy(s.id, "mock", { ...inputOf(s), allocation: { mode: "basket", basketId } } as never);
    const dry = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: true })).body;
    expect(dry.staleReservations).toHaveLength(4);
    expect(app.store.getKv("planver:" + s.id)).toBeNull(); // a dry run writes nothing, not even the version
    expect(dry.state).toMatchObject({ requiresReplanning: true, stalePlans: 4, nextAction: "REPLAN", availableUsd: 3.8, reservedUsd: 0 });
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true); // a dry run writes nothing

    const done = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: false })).body;
    expect(done.staleReservations).toHaveLength(4);
    expect(done.state.requiresReplanning).toBe(false);
    const journal = app.store.db.prepare("SELECT value FROM settings WHERE key LIKE ?").all(`replan:${s.id}:%`) as { value: string }[];
    expect(JSON.parse(journal[0]!.value).released).toHaveLength(4);
    // Again: nothing left to do.
    const again = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: false })).body;
    expect(again.staleReservations).toHaveLength(0);
    expect(pot(s.id)).toBe(DEPOSIT);
  });

  it("cancels unsigned buys of the old plan with their money back free, and leaves a sent one to settle", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const legs = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    await app.executor.drive(legs[0]!.id, 1); // signed and sent
    expect(app.store.getExecution(legs[0]!.id)!.status).toBe("submitted");
    const basketId = await liquid12(legs.map((e) => e.assetOut!));

    expect((await put(`/api/strategies/${s.id}`, { ...inputOf(s), allocation: { mode: "basket", basketId } })).status).toBe(200);
    expect(legs.slice(1).map((e) => app.store.getExecution(e.id)!.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(app.store.getExecution(legs[0]!.id)!.status).toBe("submitted");
    const state = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(BigInt(state.funds[0]!.pendingSettlement)).toBe(BigInt(legs[0]!.amountIn));
    expect(BigInt(state.funds[0]!.available)).toBe(DEPOSIT - BigInt(legs[0]!.amountIn));
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(books(s.id).report.balanced).toBe(true);
  });

  it("a buy reconfigured while it waited is not signed: the executor retires it before signing", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const [leg] = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    // A change that reached the database without the API's replan (another process, an older version).
    app.store.saveStrategy(s.id, "mock", { ...inputOf(s), maxPriceImpactBps: 50 } as never);
    const after = await app.executor.drive(leg!.id, 2);
    expect(after).toMatchObject({ status: "cancelled", error: expect.stringMatching(/superseded/) });
    expect(after.txs).toHaveLength(0);
    // How buys are made changed, not what the token is owed: its money stays kept for it, never spread over the basket.
    expect(app.store.db.prepare("SELECT reserved_for FROM credits WHERE source_execution_id = ?").get(leg!.id)).toEqual({
      reserved_for: leg!.params.legToken ?? leg!.assetOut,
    });
  });

  it("money kept by batches planned before allocation fingerprints: kept while the configuration is unchanged, freed once it changes", async () => {
    const { s } = await keptForFour();
    app.store.db.exec("UPDATE batches SET plan = json_remove(plan, '$.allocationFingerprint')");
    await app.scheduler.tick();
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(4);
    // Which part of an older configuration changed can't be told: such money is freed, as it always was.
    const edited = await put(`/api/strategies/${s.id}`, { ...inputOf(s), feeLevel: "standard" });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(0);
  });

  it("a new fee level, fee limit, slippage or price-impact limit keeps what each token is owed", async () => {
    const { s, four } = await keptForFour();
    const edited = await put(`/api/strategies/${s.id}`, { ...inputOf(s), feeLevel: "standard", maxFeePct: 3, slippageBps: 150, maxPriceImpactBps: 300 });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const kept = app.store.openCredits(s.id).filter((c) => c.reservedFor !== null);
    expect(kept).toHaveLength(4);
    expect(new Set(kept.map((c) => c.reservedFor))).toEqual(new Set(four));
  });

  it("a new name or schedule replans nothing; new weights of the same basket do", async () => {
    const { s, four } = await keptForFour();
    const renamed = await put(`/api/strategies/${s.id}`, { ...inputOf(s), name: "Renamed", schedule: { mode: "threshold", minBatchUsd: 5 } });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(4);
    expect((await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body.configurationVersion).toBe(1);

    const basket = app.store.getBasket(s.allocation.mode === "basket" ? s.allocation.basketId : "")!;
    const items = basket.items.map((i, n) => ({ token: i.token, weightBps: n === 0 ? 600 : n === 1 ? 400 : i.weightBps }));
    expect((await put(`/api/baskets/${basket.id}`, { name: basket.name, chain: "mock", items })).status).toBe(200);
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(four).toHaveLength(4);
  });

  it("a read-only key may look (dry run) but not retire plans", async () => {
    const { s } = await keptForFour();
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "watcher", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("POST", `/api/strategies/${s.id}/replan`, { dryRun: true }, auth)).status).toBe(200);
    expect((await call("GET", `/api/strategies/${s.id}/plan-state`, undefined, auth)).status).toBe(200);
    expect((await call("POST", `/api/strategies/${s.id}/replan`, { dryRun: false }, auth)).status).toBe(403);
  });

  it("a strategy switched off forgets why it waited", async () => {
    const { s } = await keptForFour();
    await app.scheduler.tick();
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/kept for/);
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: false } })).statusCode).toBe(200);
    await app.scheduler.tick();
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toBeNull();
  });
});

describe("gas status under a slow or failing RPC", () => {
  it("an unreadable balance is 503, never zero; a fee estimate stuck behind the venue's queue is reported unknown in time", async () => {
    const w = await setupWallet();
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValueOnce(new Error("HTTP 429 Too Many Requests"));
    const failed = await call<{ error: string }>("GET", `/api/wallets/${w.id}/gas`);
    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({ error: "balances_unavailable" });

    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(() => new Promise(() => {}));
    const started = Date.now();
    const slow = await call<{ native: string; swapFee: { economy: string | null }; runway: number | null }>("GET", `/api/wallets/${w.id}/gas`);
    expect(slow.status).toBe(200);
    expect(slow.body).toMatchObject({ swapFee: { economy: null }, runway: null });
    expect(BigInt(slow.body.native)).toBeGreaterThan(0n);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);
});

describe("coverage benchmark", () => {
  type Op = import("@diversify/shared").Operation;
  type Report = import("@diversify/shared").BenchmarkReport;
  async function runOnce(body: Record<string, unknown>): Promise<Report> {
    const started = await call<Op>("POST", "/api/benchmarks", body);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    let op = started.body;
    for (let i = 0; i < 400 && op.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      op = (await call<Op>("GET", `/api/operations/${op.id}`)).body;
    }
    expect(op.status, op.error ?? "").toBe("done");
    return op.result as Report;
  }

  it("counts the whole catalog per issuer, quotes a seeded sample both ways, and repeats on the same tokens", async () => {
    const first = await runOnce({ chain: "mock", sample: 8, sizesUsd: [1, 10] });
    expect(first.catalog).toEqual([expect.objectContaining({ provider: "xstocks", tokens: TICKERS.length })]);
    expect(first.sampled).toBe(8);
    for (const s of first.bySize) expect(Object.values(s.counts).reduce((a, b) => a + b, 0)).toBe(8);
    expect(first.errors).toBe(0);
    const again = await runOnce({ chain: "mock", sample: 8, sizesUsd: [1, 10] });
    expect(again.usable.map((u) => u.token).sort()).toEqual(first.usable.map((u) => u.token).sort());
    const reports = (await call<Report[]>("GET", "/api/benchmarks/mock")).body;
    expect(reports.map((r) => r.id)).toEqual([again.id, first.id]);
  });

  it("starting one takes the admin scope; reading the reports doesn't", async () => {
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "reader", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("POST", "/api/benchmarks", { chain: "mock", sample: 1 }, auth)).status).toBe(403);
    expect((await call("GET", "/api/benchmarks/mock", undefined, auth)).status).toBe(200);
  });
});

describe('Tech Future 20 with maxAssetsPerBuy "all": every token keeps its share, the unaffordable ones are kept per token', () => {
  /** Ten tokens at 7% and ten at 3%. The light ones with a thin pool or no route are the ones that can't be bought at all. */
  const HEAVY = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "AVGO", "ADBE", "AMD"];
  const LIGHT = ["ORCL", "CRM", "INTC", "CSCO", "QCOM", "TXN", "INTU", "NOW", "IBM", "NFLX"];
  const cheap = ["INTC", "CSCO", "QCOM", "TXN", "NOW", "IBM", "NFLX"];

  /** A buy costs $0.002 in fees: at a 1% fee share the smallest buy is $0.20 (economy, half of it: $0.40). */
  const cheapFees = () => {
    const coin = (usd: number) => BigInt(Math.round((usd / MOCK_NATIVE_PRICE_USD) * 1e18));
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.0016));
    vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(coin(0.0004));
  };

  async function strategyOf(walletId: string, patch: Record<string, unknown>): Promise<Strategy> {
    for (const ticker of TICKERS)
      app.store.db.prepare("UPDATE tokens SET asset_class = 'crypto', stock = NULL WHERE chain = 'mock' AND address = ?").run(tokenOf(ticker));
    const basket = await call<{ id: string }>("POST", "/api/baskets", {
      name: "Tech Future 20, 7% and 3%",
      chain: "mock",
      items: [...HEAVY.map((t) => ({ token: tokenOf(t), weightBps: 700 })), ...LIGHT.map((t) => ({ token: tokenOf(t), weightBps: 300 }))],
    });
    expect(basket.status, JSON.stringify(basket.body)).toBe(200);
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "TF20 all",
      enabled: true,
      walletId,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxAssetsPerBuy: "all",
      maxPriceImpactBps: 100,
      maxFeePct: 1,
      catchUpBps: 0,
      ...patch,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }
  const kept = (strategyId: string, ticker: string) =>
    app.store
      .openCredits(strategyId)
      .filter((c) => c.reservedFor === tokenOf(ticker))
      .reduce((sum, c) => sum + BigInt(c.amount), 0n);

  it("plans all 20 legs of 3.80, buys the 10 that are worth their fee, keeps the other 10 per token, and buys them once what is kept is", async () => {
    cheapFees();
    const w = await setupWallet();
    const s = await strategyOf(w.id, { executionMode: "adaptive" });
    expect(s.maxAssetsPerBuy).toBe("all");

    const first = await depositUsdt(w, DEPOSIT);
    const buys = first.filter((e) => e.kind === "auto_buy");
    expect(app.store.getBatch(buys[0]!.batchId!)!.plan.legs).toHaveLength(20);
    // 7% of 3.80 is 0.266, worth a buy at a $0.20 minimum; 3% is 0.114, not.
    expect(buys.map((e) => e.assetOut).sort()).toEqual(HEAVY.map(tokenOf).sort());
    for (const e of buys) expect(e.amountIn).toBe("266000");
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(114_000n);
    await driveAll(buys);
    let b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT);
    expect(b.unexplained).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.report.balanced).toBe(true);

    // A second deposit: the heavy ones again; the light ones are kept again, 0.228 for each, and the next tick buys them.
    const second = await depositUsdt(w, DEPOSIT);
    expect(second.filter((e) => e.kind === "auto_buy").map((e) => e.amountIn)).toEqual(Array(10).fill("266000"));
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(228_000n);
    await app.scheduler.tick();
    const accumulated = app.store
      .listExecutions({ kind: "auto_buy", status: "pending", limit: 100, offset: 0 })
      .items.map((e) => app.store.getExecution(e.id)!)
      .filter((e) => LIGHT.some((t) => e.assetOut === tokenOf(t)));
    expect(accumulated).toHaveLength(10);
    for (const e of accumulated) expect(e.amountIn).toBe("228000");
    await driveAll(second);
    const done = await driveAll(accumulated);
    // The seven that can be bought are bought with everything kept for them; the other three (no route, a thin pool) go back to
    // being kept for their token, set aside, and nothing was asked of Jupiter twice for INTUx.
    expect(
      done
        .filter((e) => e.status === "confirmed")
        .map((e) => e.assetOut)
        .sort(),
    ).toEqual(cheap.map(tokenOf).sort());
    for (const t of ["INTU", "ORCL", "CRM"]) expect(kept(s.id, t)).toBe(228_000n);
    for (const t of cheap) expect(kept(s.id, t)).toBe(0n);
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1);
    b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT * 2n);
    expect(b.unexplained).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.report.balanced).toBe(true);
    expect(b.available).toBe(3n * 228_000n); // what is left is exactly what is kept for the three

    // Third deposit: the tokens set aside keep their share too (342,000 each), and are not asked about again.
    await driveAll(await depositUsdt(w, DEPOSIT));
    for (const t of ["INTU", "ORCL", "CRM"]) expect(kept(s.id, t)).toBe(342_000n);
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1);
    expect(books(s.id).unexplained).toBe(0n);
    expect(books(s.id).report.balanced).toBe(true);
  });

  it("economy waits where adaptive buys: at half the fee share nothing of 3.80 is worth a buy, and the pot stays whole", async () => {
    cheapFees();
    const w = await setupWallet();
    const s = await strategyOf(w.id, { executionMode: "economy" });
    expect(await depositUsdt(w, DEPOSIT)).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(
      /Accumulating: \$3\.80 in the pot, the share of each token is below the smallest buy \(\$0\.40/,
    );
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([DEPOSIT.toString()]);
    // Twice the money: 7% is 0.532, worth a buy at $0.40; 3% is 0.228, not.
    const legs = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    expect(legs.map((e) => e.assetOut).sort()).toEqual(HEAVY.map(tokenOf).sort());
    for (const e of legs) expect(e.amountIn).toBe("532000");
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(228_000n);
    await driveAll(legs);
    expect(books(s.id).report.balanced).toBe(true);
  });
});
