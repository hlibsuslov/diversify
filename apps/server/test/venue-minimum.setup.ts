import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { NATIVE, type Strategy, type Tradability, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

/**
 * Ondo on Solana, on the simulator: two stocks whose pools are too thin for any buy and whose only venue takes no order under $1, next to
 * three tokens that fill at any size, bought from weekly deposits of $3 to $10 (docs/adr/0013-a-slice-waits-for-its-venues-minimum.md).
 */
export const address = (n: number) => `0x00000000000000000000000000000000000002${n.toString(16).padStart(2, "0")}`;
export const [GOLD, OIL, A, B, C] = [1, 2, 3, 4, 5].map(address) as [string, string, string, string, string];
for (const [i, a] of [GOLD, OIL, A, B, C].entries()) MOCK_TOKENS.push({ address: a, symbol: `mV${i}`, name: `Mock ${i}`, decimals: 8, priceUsd: 20 + i });
export const mUSD = MOCK_TOKENS[0]!.address;
/** A second coin deposits arrive in: every coin of the pot is a swap of its own. */
export const EUR = address(6);
MOCK_TOKENS.push({ address: EUR, symbol: "mEUR", name: "Mock Euro", decimals: 6, priceUsd: 1 });
export const COLD = `0x${"cd".repeat(20)}`;
export const usd = (n: number) => BigInt(Math.round(n * 1e6));
export const coin = (n: number) => BigInt(Math.round((n / MOCK_NATIVE_PRICE_USD) * 1e18));
export const WEIGHTS = [
  { token: GOLD, weightBps: 700 },
  { token: OIL, weightBps: 500 },
  { token: A, weightBps: 4_000 },
  { token: B, weightBps: 2_800 },
  { token: C, weightBps: 2_000 },
];

export let app: App;
export let server: FastifyInstance;
export let dir = "";
export let seq = 0;
export const nextSeq = () => ++seq;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-venue-min-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  // Nothing here outlives the run, and a flush to disk at every write is much of the file's time.
  app.store.db.exec("PRAGMA synchronous = OFF");
  server = await buildServer(app);
  expect((await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: "correct horse battery staple" } })).statusCode).toBe(200);
  app.store.setKv(BOOK_KEY, [{ id: randomUUID(), chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }]);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const other of app.store.listStrategies()) app.store.setStrategyEnabled(other.id, false);
  const mock = app.chains.mock;
  mock.venueDepthUsd = 50_000_000;
  mock.venueMinBuyUsd = 1;
  for (const t of [GOLD, OIL]) {
    app.executor.health.recordSuccess("mock", t);
    for (const from of [mUSD, EUR]) mock.pairDepthUsd.set(`${from}>${t}`, 0.5);
    measured(t, 0.35, false);
  }
  vi.spyOn(mock, "estimateSwapFee").mockResolvedValue(coin(0.0008));
  vi.spyOn(mock, "estimateApprovalFee").mockResolvedValue(0n);
});
afterEach(() => {
  vi.restoreAllMocks();
  app.chains.mock.venueDepthUsd = null;
  app.chains.mock.venueMinBuyUsd = null;
  app.chains.mock.pairDepthUsd.clear();
});

/** What the pools last said about a buy of `size` dollars. */
export function measured(token: string, size: number, fills: boolean, checkedAt = new Date().toISOString()): void {
  const venue = { source: "mock", router: null, executable: true, amountOut: "1", priceImpactBps: fills ? 10 : 3_000, error: null };
  app.store.setKv(`tradability:mock:${token}`, {
    chain: "mock",
    token,
    symbol: null,
    quoteAsset: mUSD,
    checkedAt,
    sizes: [
      {
        usd: size,
        amountIn: "1",
        status: fills ? "TRADABLE" : "EXCESSIVE_PRICE_IMPACT",
        reason: null,
        buy: venue,
        sell: venue,
        alternatives: [],
        roundTripCostPct: fills ? 0.2 : 60,
        referenceDeviationPct: null,
      },
    ],
    maxTradableUsd: fills ? size : null,
    status: fills ? "TRADABLE" : "EXCESSIVE_PRICE_IMPACT",
  } satisfies Tradability);
}
export const unmeasured = (token: string) => app.store.db.prepare("DELETE FROM settings WHERE key = ?").run(`tradability:mock:${token}`);

export async function api<T>(method: "GET" | "POST" | "PATCH", url: string, payload?: unknown): Promise<T> {
  const res = await server.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
  return res.json() as T;
}

export async function setup(patch: Record<string, unknown> = {}, items = WEIGHTS): Promise<{ w: Wallet; s: Strategy; input: object }> {
  const w = await api<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `W${nextSeq()}` });
  app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
  await app.monitor.tick("mock");
  const basket = await api<{ id: string }>("POST", "/api/baskets", { name: `B${seq}`, chain: "mock", items });
  for (const token of [GOLD, OIL])
    app.store.setTokenStock("mock", token, {
      provider: "ondo",
      ticker: "SLV",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
  const input = {
    name: `S${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: "all",
    executionMode: "instant",
    pricingPolicy: "ANY_TIME_DEX",
    stockRules: { tradingHours: "any", maxPremiumPct: null, closedMarket: "wait" },
    maxPriceImpactBps: 300,
    ...patch,
  };
  const s = await api<Strategy>("POST", "/api/strategies", input);
  return { w, s, input };
}

export const executions = (s: Strategy) => app.store.listExecutions({ strategyId: s.id, kind: "auto_buy", limit: 5_000, offset: 0 }).items;
export const inUsd = (e: ExecutionRow) => Number(e.amountIn) / 1e6;
export const keptFor = (s: Strategy, token: string) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.reservedFor === token)
    .reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);
export const potOf = (s: Strategy) => app.store.openCredits(s.id).reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);
export const spentOn = (s: Strategy) => {
  const out = new Map<string, number>();
  for (const e of executions(s)) if (e.status === "confirmed") out.set(e.assetOut!, (out.get(e.assetOut!) ?? 0) + inUsd(e));
  return out;
};

/** What each coin still holds, kept for a token or free. */
export const idle = (s: Strategy, asset: string, token: string | null) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.asset === asset && c.reservedFor === token)
    .reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);

/** Runs the engine until it has nothing left to do: the batch, its buys, then what the kept money makes up. */
export async function settle(s: Strategy): Promise<void> {
  for (let round = 0; round < 4; round++) {
    await app.scheduler.tick();
    for (const e of executions(s)) if (["pending", "quoted", "simulated", "signed", "submitted"].includes(e.status)) await app.executor.drive(e.id);
  }
}
export async function deposit(w: Wallet, s: Strategy, amount: number, asset = mUSD): Promise<void> {
  app.chains.mock.injectDeposit(w.address, asset, usd(amount));
  await app.monitor.tick("mock");
  await settle(s);
}

export const WEEKLY = [5, 3, 10, 4, 7, 3, 8, 6, 3, 9, 5, 4, 10, 3, 6, 7];
