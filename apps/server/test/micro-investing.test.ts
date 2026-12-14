import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NATIVE, type Strategy, type StrategyReadiness, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import type { ChainDriver } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

/**
 * "$2 into 20 tokens": twenty equal weights, a 1% fee limit, and Solana's fees of the incident (a Jupiter swap ~$0.000864, a token
 * send ~$0.000288, no approval). Kept on the wallet each buy costs 0.86% of $0.10; forwarded, 1.15%. What the engine buys, keeps and
 * says it needs, per fee policy.
 */
const TOKENS = Array.from({ length: 20 }, (_, i) => {
  const address = `0x00000000000000000000000000000000000001${(i + 10).toString(16).padStart(2, "0")}`;
  MOCK_TOKENS.push({ address, symbol: `mX${i}`, name: `Mock stock ${i}`, decimals: 18, priceUsd: 100 + i });
  return { token: address, weightBps: 500 };
});
const mUSD = MOCK_TOKENS[0]!.address;
const E18 = 10n ** 18n;
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const coin = (v: number) => BigInt(Math.round((v / MOCK_NATIVE_PRICE_USD) * 1e18));
const HOLD_WALLET = `0x${"ab".repeat(20)}`;

let app: App;
let server: FastifyInstance;
let dir = "";
let seq = 0;

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.json() as T };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-micro-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await call("POST", "/api/vault/init", { password: "correct horse battery staple" })).status).toBe(200);
  app.store.setKv(BOOK_KEY, [{ id: randomUUID(), chain: "mock", address: HOLD_WALLET, label: "HOLD", createdAt: new Date().toISOString() }]);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (app.chains.mock as Partial<ChainDriver>).estimateDeliveryFee;
});

function solanaFees(): void {
  vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.000864));
  vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(0n);
  (app.chains.mock as Partial<ChainDriver>).estimateDeliveryFee = async () => coin(0.000288);
}

async function setup(patch: Record<string, unknown>, items = TOKENS): Promise<{ w: Wallet; s: Strategy }> {
  const w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `W${++seq}` })).body;
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  await app.monitor.tick("mock");
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Twenty ${seq}`, chain: "mock", items });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: `Micro ${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: "all",
    executionMode: "adaptive",
    maxFeePct: 1,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { w, s: res.body };
}

async function deposit(w: Wallet, amount: number): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 2000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, usd(amount));
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 2000, offset: 0 })
    .items.filter((e) => !before.has(e.id) && e.kind === "auto_buy")
    .map((e) => app.store.getExecution(e.id)!);
}

const potUsd = (s: Strategy) => app.store.openCredits(s.id).reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);
const kept = (s: Strategy) =>
  new Set(
    app.store
      .openCredits(s.id)
      .filter((c) => c.reservedFor !== null)
      .map((c) => c.reservedFor),
  );
const readiness = async (s: Strategy) => (await call<StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`)).body;

describe("$2 into 20 tokens at a 1% fee limit, Solana's fees", () => {
  it("kept on the wallet: all 20 are bought at $0.10 each (0.86% each), and every buy goes through", async () => {
    solanaFees();
    const { w, s } = await setup({});
    const legs = await deposit(w, 2);
    expect(legs).toHaveLength(20);
    for (const e of legs) expect(Number(e.amountIn) / 1e6).toBeCloseTo(0.1, 6);
    for (const e of legs) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(kept(s).size).toBe(0);
  });

  it("forwarded to a HOLD wallet, each buy on its own: 1.15% per buy is over 1%, so the $2 waits in the pot, and the minimum says $2.31", async () => {
    solanaFees();
    const { w, s } = await setup({ destination: { mode: "forward", address: HOLD_WALLET, delivery: "forward" } });
    expect(await deposit(w, 2)).toHaveLength(0);
    expect(potUsd(s)).toBeCloseTo(2, 6);
    const r = await readiness(s);
    // $0.001152 at 1% is a $0.1152 buy; the lightest weight is 5%: $2.304 a batch, all of every deposit.
    expect(r.basketMinimum).toMatchObject({ tokens: 20, batchUsd: expect.closeTo(2.304, 3), depositUsd: expect.closeTo(2.304, 3) });
  });

  it("forwarded, with a shared budget and equal weights: nothing more is bought, since every buy alone is 1.15% and the money kept pays for none", async () => {
    solanaFees();
    const { w, s } = await setup({ destination: { mode: "forward", address: HOLD_WALLET, delivery: "forward" }, feePolicy: "portfolio" });
    expect(await deposit(w, 2)).toHaveLength(0);
    expect(potUsd(s)).toBeCloseTo(2, 6);
  });

  it("forwarded, with a shared budget and unequal weights: 15 buys instead of 10, the batch's fees within 1% of what it spends", async () => {
    solanaFees();
    // Ten tokens at 8% ($0.16 each, 0.72% fee) and ten at 2% ($0.04, 2.9%).
    const items = TOKENS.map((t, i) => ({ token: t.token, weightBps: i < 10 ? 800 : 200 }));
    const each = await setup({ destination: { mode: "forward", address: HOLD_WALLET, delivery: "forward" } }, items);
    expect(await deposit(each.w, 2)).toHaveLength(10);
    const shared = await setup({ destination: { mode: "forward", address: HOLD_WALLET, delivery: "forward" }, feePolicy: "portfolio" }, items);
    const legs = await deposit(shared.w, 2);
    expect(legs).toHaveLength(15);
    const spentUsd = legs.reduce((sum, e) => sum + Number(e.amountIn) / 1e6, 0);
    const shares = legs.map((e) => e.params.feeAllowanceUsd as number);
    expect(shares.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0.01 * spentUsd + 1e-9);
    expect(15 * 0.001152).toBeLessThanOrEqual(0.01 * spentUsd);
    for (const e of legs) expect((await app.executor.drive(e.id)).status, e.error ?? "").toBe("confirmed");
    // The five small tokens left keep their $0.04 each.
    expect(kept(shared.s).size).toBe(5);
  });
});
