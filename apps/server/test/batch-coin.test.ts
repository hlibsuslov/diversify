import "./cheap-kdf.ts";
import "./no-pacing.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Execution, NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/**
 * Coin for a whole batch (docs/design/evm-cheaper-buys.md, D1). A buy starts only with a quarter of the reserve left
 * (executor.clampToBalance), so a wallet at its reserve pays for three quarters of it in fees: a batch of 20 to 50 legs used to run dry
 * half way, its last legs refused and the owner told to send coin. A batch now asks for the coin its own legs spend, and never plans more
 * legs than the coin it will have pays for.
 */
const FEE = 21_000n * 3_000_000_000n; // what every transaction of the simulator costs; a buy is an approval and a swap, planned at that
const RESERVE = 40n * FEE; // three quarters of it pay for 15 buys
const LEGS = 20;
const mUSD = MOCK_TOKENS[0]!.address;

let dir: string;
let app: App;
let server: FastifyInstance;
let wallet: Wallet;
let tokens: string[];
let basketId: string;

async function call<T>(method: "GET" | "POST" | "PUT", url: string, payload?: object): Promise<T> {
  const res = await server.inject({ method, url, payload });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}
const strategy = (name: string, percentBps: number) =>
  call<Strategy>("POST", "/api/strategies", {
    name,
    enabled: true,
    walletId: wallet.id,
    percentBps,
    triggerAssets: [mUSD],
    maxAssetsPerBuy: "all",
    allocation: { mode: "basket", basketId },
  });
const refills = (patch: { enabled?: boolean; refillMultiple?: number }) =>
  app.store.updateSettings({
    gasTopUp: { ...app.store.getSettings().gasTopUp, ...patch },
  });
const coin = () => app.chains.mock.getBalance(wallet.address, NATIVE);

/** A deposit of $1,000 ($50 a leg: fees far inside any limit) on a wallet holding `native`, planned and driven to its end. */
async function batch(native: bigint): Promise<{
  count: (kind: string, status: string) => number;
  done: Execution[];
  warned: string[];
}> {
  app.chains.mock.injectDeposit(wallet.address, NATIVE, native);
  app.chains.mock.injectDeposit(wallet.address, mUSD, 1_000_000_000n);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  for (const e of app.store.executionsByStatus(["pending"])) await app.executor.drive(e.id);
  const done = (await call<{ items: Execution[] }>("GET", "/api/executions?limit=100")).items;
  return {
    done,
    count: (kind, status) => done.filter((e) => e.kind === kind && e.status === status).length,
    warned: app.store.listEvents({ type: "executor.no_gas", limit: 5 }).map((e) => e.message),
  };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-batch-coin-"));
  app = await createApp(
    loadConfig({
      DIVERSIFY_DATA_DIR: dir,
      DIVERSIFY_CHAINS: "mock",
      DIVERSIFY_AUTH: "none",
    }),
  );
  server = await buildServer(app);
  await call("POST", "/api/vault/init", {
    password: "correct horse battery staple",
  });
  wallet = await call<Wallet>("POST", "/api/wallets", {
    mode: "generate",
    chain: "mock",
    label: "Twenty",
  });
  tokens = Array.from({ length: LEGS }, (_, i) => `0x${(0xf000 + i).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) =>
    registerMockToken({
      address,
      symbol: `T${i}`,
      name: `Token ${i}`,
      decimals: 18,
      priceUsd: 10 + i,
    }),
  );
  basketId = (
    await call<{ id: string }>("POST", "/api/baskets", {
      name: "Twenty",
      chain: "mock",
      items: tokens.map((token) => ({ token, weightBps: 10_000 / LEGS })),
    })
  ).id;
  app.store.updateSettings({
    gasReserve: {
      ...app.store.getSettings().gasReserve,
      mock: RESERVE.toString(),
    },
  });
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a wallet that holds exactly its gas reserve, and a batch of 20 legs", () => {
  it("buys all 20 tokens: the batch refills the coin its own swaps will spend, once, and warns nobody", async () => {
    await strategy("Twenty", 10_000);
    const { count, warned } = await batch(RESERVE);
    expect([count("auto_buy", "confirmed"), count("auto_buy", "skipped"), count("gas_topup", "confirmed")]).toEqual([LEGS, 0, 1]);
    expect(warned).toEqual([]);
    // Sized for what the legs spend and no more: the last buy starts at the floor for a buy, and the wallet ends below its reserve.
    expect(await coin()).toBeGreaterThanOrEqual(RESERVE / 4n - FEE);
    expect(await coin()).toBeLessThan(RESERVE);
  });

  for (const [name, patch] of [
    ["the refill's ceiling is the reserve itself", { refillMultiple: 1 }],
    ["refills are off", { enabled: false }],
  ] as const)
    it(`plans only the legs its coin pays for when ${name}: none is refused, and the others wait for the next batch`, async () => {
      refills(patch);
      await strategy("Twenty", 10_000);
      const { count, warned, done } = await batch(RESERVE);
      expect(count("gas_topup", "confirmed")).toBe(0);
      expect(count("auto_buy", "skipped")).toBe(0);
      expect(count("auto_buy", "confirmed")).toBe(done.length);
      expect(done.length).toBeGreaterThan(0);
      expect(done.length).toBeLessThan(LEGS);
      expect(warned).toEqual([]);
      expect(await coin()).toBeGreaterThanOrEqual(RESERVE / 4n - 2n * FEE);
    });

  it("a wallet with coin for one buy and no refill still buys one token", async () => {
    refills({ enabled: false });
    await strategy("Twenty", 10_000);
    const { count, done } = await batch(RESERVE / 4n);
    expect(done.map((e) => [e.kind, e.status])).toEqual([["auto_buy", "confirmed"]]);
    expect(count("auto_buy", "skipped")).toBe(0);
  });

  it("is refilled no further while gas is five times dearer: the ceiling holds, fewer legs are planned, none is refused", async () => {
    app.chains.mock.feeMultiplier = 5n;
    await strategy("Twenty", 10_000);
    const before = RESERVE;
    const { count, done } = await batch(before);
    const refill = done.filter((e) => e.kind === "gas_topup");
    expect(refill.length).toBeLessThanOrEqual(1);
    expect(count("auto_buy", "skipped")).toBe(0);
    expect(count("auto_buy", "confirmed")).toBeGreaterThan(0);
    expect(count("auto_buy", "confirmed")).toBeLessThan(LEGS);
    // Never past reserve x refillMultiple (3 by default), whatever the legs would need.
    for (const e of refill) expect(BigInt(e.actualOut ?? "0") + before).toBeLessThanOrEqual(3n * RESERVE + FEE);
    // The next batch finds a wallet that does not ask for the same refill again: it plans what the coin pays for.
    await app.scheduler.tick();
    expect(app.store.executionsByStatus(["pending"]).filter((e) => e.kind === "gas_topup")).toEqual([]);
  });
  it("waits, naming the coin, when a signature must find more than the refill's ceiling allows; nothing is planned or refused", async () => {
    // What an Ethereum node wants held at a high base fee (ChainDriver.signingRoom); the simulator has none of its own.
    Object.assign(app.chains.mock, { signingRoom: async () => 3n * RESERVE });
    const s = await strategy("Twenty", 10_000);
    const { done, warned } = await batch(RESERVE);
    expect(done).toEqual([]);
    expect(warned).toEqual([]);
    const { potReason } = await call<{ potReason: string | null }>("GET", `/api/strategies/${s.id}/readiness`);
    expect(potReason).toMatch(
      /^Waiting for MOCK: one buy must find 0\.00768\d* MOCK on the wallet when it is signed at this network fee; it will have 0\.00252, and the refill setting allows 0\.00756$/,
    );
  });
});

describe("two strategies on one wallet", () => {
  it("do not both plan the same refill: the second counts the first one's as coming and its buys' fees as spent", async () => {
    await strategy("Half A", 5_000);
    await strategy("Half B", 5_000);
    const { count, done, warned } = await batch(8n * FEE);
    expect([count("auto_buy", "confirmed"), count("auto_buy", "skipped")]).toEqual([2 * LEGS, 0]);
    expect(warned).toEqual([]);
    const [first, second] = done
      .filter((e) => e.kind === "gas_topup")
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((e) => BigInt(e.amountIn));
    // The first restores the reserve and pays for its own legs; the second only for its own legs.
    expect(first).toBeDefined();
    expect(second ?? 0n).toBeLessThan(first! / 2n);
  });
});

describe("a buy refused for coin while the pot can refill it", () => {
  it("warns nobody: the next batch buys the coin itself", async () => {
    await strategy("Twenty", 10_000);
    app.chains.mock.injectDeposit(wallet.address, NATIVE, 3n * FEE); // under the floor for a buy, enough for a refill's approval and swap
    app.chains.mock.injectDeposit(wallet.address, mUSD, 1_000_000_000n);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    // The buys before their refill: what happens when it failed.
    const first = app.store.executionsByStatus(["pending"]).find((e) => e.kind === "auto_buy")!;
    await app.executor.drive(first.id);
    expect(app.store.getExecution(first.id)).toMatchObject({ status: "skipped" });
    expect(app.store.listEvents({ type: "executor.no_gas", limit: 5 })).toEqual([]);
    refills({ enabled: false });
    const second = app.store.executionsByStatus(["pending"]).find((e) => e.kind === "auto_buy")!;
    await app.executor.drive(second.id);
    expect(app.store.listEvents({ type: "executor.no_gas", limit: 5 })).toHaveLength(1);
  });
});

describe("the refill ceiling on a wallet two strategies share", () => {
  it("is held on the wallet's balance (reserve x refillMultiple), not only on a projection", async () => {
    app.chains.mock.feeMultiplier = 2n;
    await strategy("Half A", 5_000);
    await strategy("Half B", 5_000);
    const ceiling = 3n * RESERVE;
    app.chains.mock.injectDeposit(wallet.address, NATIVE, ceiling); // already at the ceiling
    app.chains.mock.injectDeposit(wallet.address, mUSD, 1_000_000_000n);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const pending = app.store.executionsByStatus(["pending"]);
    const refill = pending.filter((e) => e.kind === "gas_topup");
    // Only the refills are driven: the wallet's real balance right after them.
    for (const e of refill) await app.executor.drive(e.id);
    const after = await coin();
    expect(after).toBeLessThanOrEqual(ceiling + FEE);
  });
});

describe("a refill the 15% cap keeps under the floor for a buy", () => {
  it("buys no refill that lets no buy start, plans no leg that would be refused, and says what the pot waits for", async () => {
    const big = 4000n * FEE; // a buy starts with 1000 fees on the wallet (~$37.8); 15% of a $100 pot buys ~397
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: big.toString() } });
    const s = await strategy("Twenty", 10_000);
    app.chains.mock.injectDeposit(wallet.address, NATIVE, 6n * FEE);
    app.chains.mock.injectDeposit(wallet.address, mUSD, 100_000_000n);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    expect(app.store.executionsByStatus(["pending"])).toEqual([]);
    const ready = await call<{ potReason: string | null }>("GET", `/api/strategies/${s.id}/readiness`);
    expect(ready.potReason).toMatch(
      /^Waiting for MOCK for network fees: a buy starts with 0\.063 MOCK on the wallet, it holds 0\.000378, and a refill may take 15% of the pot, which brings 0\.02\d+\. Send 0\.062622 MOCK or more/,
    );
    expect(app.store.openCredits(s.id)).toHaveLength(1);
    // A pot large enough for the refill to reach the floor buys as before.
    app.chains.mock.injectDeposit(wallet.address, mUSD, 900_000_000n);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const planned = app.store.executionsByStatus(["pending"]);
    expect(planned.filter((e) => e.kind === "gas_topup")).toHaveLength(1);
    expect(planned.filter((e) => e.kind === "auto_buy").length).toBeGreaterThan(0);
  });
});
