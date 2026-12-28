import "./cheap-kdf.ts";
import "./no-pacing.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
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

export const E18 = 10n ** 18n;
export const mUSD = MOCK_TOKENS[0]!.address; // the simulator's dollar, 6 decimals like USDT
export const PASSWORD = "correct horse battery staple";
export const DEPOSIT = 3_800_000n; // 3.80
/** A Wednesday, 10:00 in New York: the US session is open, so the issuer's price counts as current. */
export const SESSION = new Date("2026-12-16T15:00:00Z");

export const TICKERS = [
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
export const NO_REFERENCE = new Set(["NOW", "IBM"]);
/** A pool of $5 a side: $0.19 moves the price by about 4%, over the 1% limit and the small change a buy may pass it by (ADR 0034). */
export const THIN = new Set(["ORCL", "CRM"]);
export const tokenOf = (ticker: string) => `0x${(0xf00 + TICKERS.indexOf(ticker as (typeof TICKERS)[number])).toString(16).padStart(40, "0")}`;
export const INTU = tokenOf("INTU");

export let dir: string;
export let app: App;
export let server: FastifyInstance;

export async function call<T>(method: "GET" | "POST", url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, ...(headers ? { headers } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

export async function setupWallet(): Promise<Wallet> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  expect(res.status).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, E18); // gas money, before any strategy: nobody's pot
  await app.monitor.tick("mock");
  return res.body;
}

export async function registerBasketTokens(): Promise<void> {
  for (const ticker of TICKERS) {
    const address = tokenOf(ticker);
    registerMockToken({
      address,
      symbol: `${ticker}x`,
      name: `${ticker} xStock`,
      decimals: 8,
      priceUsd: 200,
      ...(THIN.has(ticker) ? { poolDepthUsd: 5 } : {}),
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
export async function techFuture20(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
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
export async function depositUsdt(w: Wallet, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!);
}

export async function driveAll(rows: ExecutionRow[]): Promise<ExecutionRow[]> {
  const out: ExecutionRow[] = [];
  for (const e of rows) out.push(await app.executor.drive(e.id));
  return out;
}

/** The pot's books for the dollar: every unit of what was deposited is in exactly one place. */
export function books(strategyId: string) {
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

export let quoteCalls: string[];

beforeEach(async () => {
  // The clock starts in the session and runs on: request pacing needs time to pass.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(SESSION);
  dir = mkdtempSync(join(tmpdir(), "diversify-incident-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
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
