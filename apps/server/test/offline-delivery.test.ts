import dns from "node:dns";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/**
 * An isolated install: no DNS, HTTP, WebSocket or telemetry leaves the machine. The simulator chain, its fixtures and the engine's
 * own loops must run a whole cycle (deposit → batch → direct buys) without any of them, and a missing price must stop a trade
 * that has a USD limit, never wave it through.
 */

const E18 = 10n ** 18n;
const [, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";

let dir: string;
let app: App;
let server: FastifyInstance;
let outbound: string[];

function blockNetwork() {
  outbound = [];
  const refuse = (what: string) => {
    outbound.push(what);
    throw new Error(`offline test: ${what}`);
  };
  vi.stubGlobal("fetch", (input: unknown) => refuse(`fetch ${String(input)}`));
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(url: unknown) {
        refuse(`websocket ${String(url)}`);
      }
    },
  );
  vi.spyOn(dns, "lookup").mockImplementation(((host: string) => refuse(`dns.lookup ${host}`)) as never);
  vi.spyOn(dns, "resolve").mockImplementation(((host: string) => refuse(`dns.resolve ${host}`)) as never);
  vi.spyOn(dns.promises, "lookup").mockImplementation((async (host: string) => refuse(`dns.promises.lookup ${host}`)) as never);
  vi.spyOn(net, "connect").mockImplementation(((...a: unknown[]) => refuse(`net.connect ${JSON.stringify(a[0])}`)) as never);
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(((...a: unknown[]) => refuse(`socket.connect ${JSON.stringify(a[0])}`)) as never);
  vi.spyOn(tls, "connect").mockImplementation(((...a: unknown[]) => refuse(`tls.connect ${JSON.stringify(a[0])}`)) as never);
}

async function boot() {
  // Every outside data source switched off, as in an isolated install; only the simulator chain is enabled.
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.updateSettings({ marketData: { dexscreener: false, tokenLists: false, jupiterTokens: false } });
  server = await buildServer(app);
}

async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

async function setup(): Promise<{ wallet: Wallet; strategy: Strategy }> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const wallet = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(wallet.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  expect((await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD })).status).toBe(200);
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Two",
    chain: "mock",
    items: [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ],
  });
  const strategy = await call<Strategy>("POST", "/api/strategies", {
    name: "Offline stack",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: ["*", NATIVE],
    rebalance: "weights",
    maxAssetsPerBuy: 5,
    allocation: { mode: "basket", basketId: basket.body.id },
    destination: { mode: "forward", address: COLD, delivery: "direct_or_defer" },
  });
  expect(strategy.status, JSON.stringify(strategy.body)).toBe(200);
  return { wallet, strategy: strategy.body };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-offline-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  blockNetwork();
  await boot();
});
afterEach(async () => {
  await server.close();
  app.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("no network at all", () => {
  it("the blocker itself works: a fetch or a lookup would be caught and recorded", async () => {
    expect(() => fetch("https://example.com/prices")).toThrow(/offline test/);
    expect(() => dns.lookup("example.com", () => undefined)).toThrow(/offline test/);
    await expect(dns.promises.lookup("example.com")).rejects.toThrow(/offline test/);
    expect(outbound).toEqual(["fetch https://example.com/prices", "dns.lookup example.com", "dns.promises.lookup example.com"]);
    outbound.length = 0;
  });

  it("a full cycle on the simulator (deposit, batch, direct buys) makes no outbound call", async () => {
    const { wallet } = await setup();
    const res = await call("POST", "/api/deposits/simulate", { walletId: wallet.id, asset: NATIVE, amount: (2n * E18).toString() });
    expect(res.status).toBe(200);
    await app.scheduler.tick();
    const buys = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
    expect(buys).toHaveLength(2);
    for (const b of buys) expect(await app.executor.drive(b.id)).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(await app.chains.mock.getBalance(COLD, mBTC)).toBeGreaterThan(0n);
    expect(await app.chains.mock.getBalance(COLD, mETH)).toBeGreaterThan(0n);
    expect(app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).total).toBe(0);
    // what the panel and the agents read, too: previews, the trace, quotes
    const batchId = buys[0]!.batchId!;
    expect((await call("GET", `/api/activity/trace/${batchId}`)).status).toBe(200);
    expect((await call("GET", "/api/overview")).status).toBe(200);
    expect(outbound).toEqual([]);
  });

  it("the background loops (monitor, executor, scheduler, token and rank refresh) stay quiet too", async () => {
    const { wallet } = await setup();
    await app.start();
    try {
      app.chains.mock.injectDeposit(wallet.address, NATIVE, 2n * E18);
      await vi.waitFor(
        () => {
          const buys = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
          expect(buys.length).toBe(2);
          expect(buys.every((b) => b.status === "confirmed")).toBe(true);
        },
        { timeout: 25_000, interval: 250 },
      );
      expect((app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items as Execution[]).every((b) => b.delivery === "direct")).toBe(true);
    } finally {
      await app.drain(2_000);
    }
    expect(outbound).toEqual([]);
  }, 40_000);
});

describe("missing price data never opens a guard", () => {
  it("a strategy limit in USD that can't be checked stops the buy before anything is signed", async () => {
    const { wallet, strategy } = await setup();
    const withLimit = { ...app.store.getStrategy(strategy.id)!, maxTradeUsd: 100 };
    expect((await call("PUT", `/api/strategies/${strategy.id}`, withLimit)).status).toBe(200);
    vi.spyOn(app.prices, "valueUsd").mockResolvedValue(null); // no price source reachable
    await call("POST", "/api/deposits/simulate", { walletId: wallet.id, asset: NATIVE, amount: (2n * E18).toString() });
    await app.scheduler.tick();
    const [buy] = app.store.listExecutions({ kind: "auto_buy", limit: 1, offset: 0 }).items;
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(buy!.id, 1);
    expect(done.status).toBe("pending"); // retried later, not skipped past the limit
    expect(done.error).toMatch(/USD price unavailable; USD limits can't be checked/);
    expect(sign).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(COLD, mBTC)).toBe(0n);
  });

  it("the same for a limit that applies to every strategy", async () => {
    const { wallet } = await setup();
    app.store.updateSettings({ globalDailyCapUsd: 10_000 });
    vi.spyOn(app.prices, "valueUsd").mockResolvedValue(null);
    await call("POST", "/api/deposits/simulate", { walletId: wallet.id, asset: NATIVE, amount: (2n * E18).toString() });
    await app.scheduler.tick();
    const [buy] = app.store.listExecutions({ kind: "auto_buy", limit: 1, offset: 0 }).items;
    const sign = vi.spyOn(app.chains.mock, "sign");
    expect((await app.executor.drive(buy!.id, 1)).error).toMatch(/USD limits can't be checked/);
    expect(sign).not.toHaveBeenCalled();
  });
});
