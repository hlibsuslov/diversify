import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASH, NATIVE, type Execution, type StrategyFundResult, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { closeDb, openDb, type Db } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { Executor } from "../src/engine/executor.ts";

// Regression tests for the faults at the edges of the money engine (review of 2026-12-22): each one fails before its fix.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(n) * 10n ** 6n;

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(label = "Deposits"): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status).toBe(200);
  // Gas money arrives before any strategy exists, so it triggers nothing.
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function strategy(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const { targetToken, items, ...rest } = patch as { targetToken?: string; items?: { token: string; weightBps: number }[] };
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Test basket",
    chain: "mock",
    items: items ?? [{ token: targetToken ?? mBTC, weightBps: 10_000 }],
  });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "BTC stack",
    enabled: true,
    walletId,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    ...rest,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Simulates a deposit, lets the scheduler spend pots, returns the executions that appeared. */
async function deposit(walletId: string, asset: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  const res = await call("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-money-edges-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a confirmed buy keeps its forward", () => {
  async function forwarding(): Promise<{ id: string; dest: string }> {
    const w = await setupWallet();
    const dest = `0x${"c0".repeat(20)}`;
    expect((await call("POST", "/api/address-book", { chain: "mock", address: dest, label: "Cold", password: PASSWORD })).status).toBe(200);
    await strategy(w.id, { destination: { mode: "forward", address: dest } });
    const [e] = await deposit(w.id, mUSD, usd(100));
    return { id: e!.id, dest };
  }
  const forwardsOf = (id: string) => app.store.childExecutions([id]).filter((c) => c.kind === "forward");
  const restarted = () => new Executor(app as unknown as ConstructorParameters<typeof Executor>[0]);

  it("when the process stops right after the confirmation", async () => {
    const { id } = await forwarding();
    // The price read after the confirmation never returns: nothing after it runs.
    const real = app.prices.valueUsd.bind(app.prices);
    vi.spyOn(app.prices, "valueUsd").mockImplementation((chain, asset, amount) =>
      app.store.getExecution(id)!.status === "confirmed" ? new Promise<never>(() => {}) : real(chain, asset, amount),
    );
    void app.executor.drive(id);
    await vi.waitFor(() => expect(app.store.getExecution(id)!.status).toBe("confirmed"));
    expect(forwardsOf(id)).toMatchObject([{ status: "pending", amountIn: app.store.getExecution(id)!.actualOut }]);
  });

  it("when an older version lost it: the restart creates it once", async () => {
    const { id, dest } = await forwarding();
    await app.executor.drive(id);
    app.store.db.prepare("DELETE FROM executions WHERE parent_id = ?").run(id);
    restarted().recover();
    restarted().recover();
    expect(forwardsOf(id)).toHaveLength(1);
    expect(await app.executor.drive(forwardsOf(id)[0]!.id)).toMatchObject({ status: "confirmed", toAddress: dest });
  });

  it.each(["direct", "none"])("but never gets one when it was delivered as %s", async (delivery) => {
    const { id } = await forwarding();
    await app.executor.drive(id);
    app.store.db.prepare("DELETE FROM executions WHERE parent_id = ?").run(id);
    app.store.db.prepare("UPDATE executions SET delivery = ? WHERE id = ?").run(delivery, id);
    restarted().recover();
    expect(forwardsOf(id)).toEqual([]);
  });
});
