import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { CHAINS, NATIVE, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { Executor } from "../src/engine/executor.ts";

const COLD = "0x1111111111111111111111111111111111111111";
const mUSD = MOCK_TOKENS[0]!.address;
const E6 = 10n ** 6n;
const E18 = 10n ** 18n;

/**
 * Transactions of a batch that are signed and were never sent (the emergency stop between signature and send; a kill between the two
 * writes leaves the same rows), and an older buy of the wallet that needs what they claim.
 */

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
  dir = mkdtempSync(join(tmpdir(), "diversify-parked-"));
});
const start = async (on: boolean) => {
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_PARALLEL_LEGS: String(on), DIVERSIFY_SWEEP: String(on) }),
  );
  server = await buildServer(app);
  await post("/api/vault/init", { password: "correct horse battery staple" });
  app.chains.mock.maxParallelBuys = 4;
};
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

async function batch(): Promise<Wallet> {
  const chain = app.chains.mock;
  const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: "W" });
  const tokens = Array.from({ length: 4 }, (_, i) => `0x${(i + 0xf000).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) => registerMockToken({ address, symbol: `P${i}`, name: `Parked ${i}`, decimals: 18, priceUsd: 10 }));
  const basket = await post<{ id: string }>("/api/baskets", { name: "B", chain: "mock", items: tokens.map((token) => ({ token, weightBps: 2_500 })) });
  await post("/api/strategies", {
    name: "S",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
    destination: { mode: "hold" },
  });
  chain.injectDeposit(wallet.address, NATIVE, E18);
  await app.monitor.tick("mock");
  chain.injectDeposit(wallet.address, mUSD, 40n * E6);
  await app.monitor.tick("mock");
  vi.setSystemTime(Date.now() + 60_000);
  await app.scheduler.tick();
  return wallet;
}
const rows = () =>
  app.store
    .listExecutions({ limit: 50, offset: 0 })
    .items.filter((e) => e.kind === "auto_buy")
    .map((e) => app.store.getExecution(e.id)!);

/** The oldest buy waits for its own next try while the others are signed and parked; then it is due, with coin for the parked ones only. */
async function parked(o: { on: boolean; runAlone: boolean }) {
  await start(o.on);
  const chain = app.chains.mock;
  const wallet = await batch();
  const oldest = app.store.dueExecutions(["pending"], 200)[0]!; // four are planned
  app.store.updateExecution(oldest.id, { nextAttemptAt: Date.now() + 3_600_000 });
  if (o.runAlone) app.store.db.prepare("UPDATE executions SET params = json_set(params, '$.runAlone', json('true')) WHERE id = ?").run(oldest.id);
  const reserve = BigInt(app.store.getSettings().gasReserve.mock ?? CHAINS.mock.defaultGasReserve);
  const fee = await chain.estimateSwapFee((oldest.params.feeLevel as "economy" | undefined) ?? "standard");
  const have = await chain.getBalance(wallet.address, NATIVE);
  (chain as unknown as { debit(w: string, a: string, n: bigint): void }).debit(wallet.address, NATIVE, have - (reserve / 4n + 2n * fee + fee / 2n));
  const sign = chain.sign.bind(chain);
  const signing = vi.spyOn(chain, "sign").mockImplementation(async (...a) => {
    const signed = await sign(...a);
    app.store.updateSettings({ killSwitch: true });
    return signed;
  });
  await app.executor.tick();
  await app.executor.drain(2_000);
  signing.mockRestore();
  const waiting = rows().filter((e) => e.status === "signed");
  expect(waiting).toHaveLength(o.on ? 3 : 1);
  expect(waiting.every((e) => e.txs[0]!.sentAt === undefined)).toBe(true);
  app.store.updateExecution(oldest.id, { nextAttemptAt: 0 });
  return { wallet, waiting };
}

const go = async (executor: Executor, steps: number) => {
  for (let i = 0; i < steps; i++) {
    vi.setSystemTime(Date.now() + 15_000);
    await executor.tick();
    await executor.drain(2_000);
  }
};
const restartedOff = () => {
  const { store, chains, vault, bus, prices, catalog, config } = app;
  const executor = new Executor({ store, chains, vault, bus, prices, catalog, config: { ...config, parallelLegs: false, sweep: false } });
  executor.recover();
  return executor;
};

describe("buys of a batch that are signed and not sent, and an older one that needs what they claim", () => {
  it.each([
    { how: "both settings on, the older one shares the wallet", on: true, runAlone: false, restart: false },
    { how: "both settings on, the older one runs alone", on: true, runAlone: true, restart: false },
    { how: "both settings off", on: false, runAlone: false, restart: false },
    { how: "restarted from on to off", on: true, runAlone: false, restart: true },
  ])("$how: they are sent, as signed, and the queue moves on", async ({ on, runAlone, restart }) => {
    const { waiting } = await parked({ on, runAlone });
    app.store.updateSettings({ killSwitch: false });
    await go(restart ? restartedOff() : app.executor, 20);
    for (const w of waiting) {
      const now = app.store.getExecution(w.id)!;
      expect(now.status).toBe("confirmed");
      expect(now.txs[0]).toMatchObject({ state: "confirmed", signed: { hash: w.txs[0]!.signed.hash } });
      expect(now.txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    }
    expect(rows().filter((e) => e.status === "signed" || e.error === "Waiting for the other work of this batch")).toEqual([]);
  });

  it("the emergency stop holds them, and a withdrawal still leaves meanwhile", async () => {
    const { wallet, waiting } = await parked({ on: true, runAlone: true });
    app.chains.mock.injectDeposit(wallet.address, mUSD, E6); // no strategy's: nobody looked for deposits since
    const sent = vi.spyOn(app.chains.mock, "broadcast");
    const signing = vi.spyOn(app.chains.mock, "sign");
    const { id } = await post<{ id: string }>("/api/withdraw", {
      walletId: wallet.id,
      asset: mUSD,
      amount: "1000",
      to: COLD,
      confirm: true,
      confirmNewAddress: { password: "correct horse battery staple", saveAs: "Cold" },
    });
    await go(app.executor, 6);
    expect(app.store.getExecution(id)).toMatchObject({ status: "confirmed", error: null });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(signing).toHaveBeenCalledTimes(1);
    for (const w of waiting) expect(app.store.getExecution(w.id)).toMatchObject({ status: "signed", txs: [{ state: "signed" }] });
  });
});
