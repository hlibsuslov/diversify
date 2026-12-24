import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Execution, NATIVE, type Preflight, type Strategy, type StrategyReadiness, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/** A wallet without the chain's coin: what readiness, preflight and the warning say about it, against what its buys really do. */

const E18 = 10n ** 18n;
const FEE = 21_000n * 3_000_000_000n; // the simulator's fee per transaction
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];

let dir: string;
let app: App;
let server: FastifyInstance;
let wallet: Wallet;
let strategy: Strategy;

async function call<T>(method: "GET" | "POST", url: string, payload?: object): Promise<T> {
  const res = await server.inject({ method, url, payload });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}
const preflight = () => call<Preflight>("GET", `/api/strategies/${strategy.id}/preflight`);
const readiness = () => call<StrategyReadiness>("GET", `/api/strategies/${strategy.id}/readiness`);
const deposit = async (asset: string, amount: bigint) => {
  app.chains.mock.injectDeposit(wallet.address, asset, amount);
  await app.monitor.tick("mock");
};
/** One round of the engine: the batch it plans, driven to its end. */
async function buy(): Promise<Execution[]> {
  await app.scheduler.tick();
  for (const e of app.store.executionsByStatus(["pending"])) await app.executor.drive(e.id);
  return (await call<{ items: Execution[] }>("GET", "/api/executions")).items;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-fee-coin-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await call("POST", "/api/vault/init", { password: "correct horse battery staple" });
  wallet = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Weekly" });
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  strategy = await call<Strategy>("POST", "/api/strategies", {
    name: "Weekly",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
  });
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a wallet without coin for network fees", () => {
  it("is a blocker of preflight that says how much to send where, before the first deposit and after it", async () => {
    for (const funded of [false, true]) {
      if (funded) await deposit(mUSD, 100_000_000n);
      const { blockers } = await preflight();
      expect(blockers).toEqual([
        {
          code: "needs_gas",
          message: "Not enough MOCK for network fees: the wallet holds 0 MOCK",
          nextAction: `Send at least 0.01 MOCK to ${wallet.address} (Simulator). The engine can't buy the first MOCK from the pot: that swap pays a network fee too.`,
        },
      ]);
    }
  });

  it("leaves no token ready, and the buys are refused just as readiness said", async () => {
    await deposit(mUSD, 100_000_000n);
    const r = await readiness();
    expect(r.assets).toMatchObject([
      { token: mBTC, state: "needs_native", plannedUsd: null, reason: "Not enough MOCK for network fees: the wallet holds 0 MOCK" },
    ]);
    expect(r.groups).toMatchObject([{ state: "needs_native", count: 1 }]);
    expect(r.needsGas).toMatchObject([{ walletId: wallet.id, address: wallet.address, held: "0" }]);
    const done = await buy();
    expect(done.length).toBeGreaterThan(0);
    for (const e of done) expect(e).toMatchObject({ status: "skipped", dvfCode: "DVF-FND-002" });
  });

  it("the pot is not called ready to buy during the pause after refused buys", async () => {
    await deposit(mUSD, 100_000_000n);
    expect((await readiness()).potReason).toBeNull();
    await buy();
    const planned = (await buy()).length; // the refused money, then the pause
    expect(await buy()).toHaveLength(planned);
    expect((await readiness()).potReason).toMatch(/^Paused until \d\d:\d\d UTC: /);
  });

  it("is not named once the asked amount is there, and the buy goes through", async () => {
    await deposit(mUSD, 100_000_000n);
    const short = (await readiness()).needsGas![0]!;
    await deposit(NATIVE, BigInt(short.send));
    const r = await readiness();
    expect(r.needsGas).toBeUndefined();
    expect(r.assets).toMatchObject([{ state: "ready" }]);
    expect((await preflight()).blockers).toEqual([]);
    expect((await buy()).find((e) => e.kind === "auto_buy")).toMatchObject({ status: "confirmed" });
  });

  it("is not named while the little coin left still pays for the engine's own refill", async () => {
    await deposit(mUSD, 1_000_000_000n);
    await deposit(NATIVE, 3n * FEE); // under the floor for a buy, enough for the refill's approval and swap
    expect(3n * FEE).toBeLessThan(E18 / 800n);
    expect((await preflight()).blockers).toEqual([]);
    const done = await buy();
    expect(done.map((e) => [e.kind, e.status]).sort()).toEqual([
      ["auto_buy", "confirmed"],
      ["gas_topup", "confirmed"],
    ]);
  });

  it("is named for the same little coin when refills are off", async () => {
    app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: false } });
    await deposit(NATIVE, 3n * FEE);
    expect((await preflight()).blockers).toMatchObject([{ code: "needs_gas", message: expect.stringContaining("holds 0.000189 MOCK") }]);
  });

  it("is warned about once, with the amount, the address and why the engine can't start the refill itself", async () => {
    await deposit(mUSD, 100_000_000n);
    await buy();
    const warned = app.store.listEvents({ type: "executor.no_gas", limit: 10 });
    expect(warned.map((e) => e.message)).toEqual([
      `Weekly: Not enough MOCK for network fees. Send at least 0.01 MOCK to ${wallet.address}; its buys wait until then, and the engine can't buy the first MOCK itself.`,
    ]);
  });
});
