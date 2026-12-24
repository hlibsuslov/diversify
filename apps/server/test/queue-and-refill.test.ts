import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { PASSWORD } from "./vault/helpers.ts";

const COLD = "0x1111111111111111111111111111111111111111";
const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];

let dir: string;
let app: App;
let server: FastifyInstance;

const post = async <T>(url: string, payload: object): Promise<T> => {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};
const wallet = (label: string) => post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-queue-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await post("/api/vault/init", { password: PASSWORD });
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a long queue", () => {
  it("does not hide a withdrawal behind the buys the emergency stop holds, however many there are", async () => {
    const [buying, leaving] = [await wallet("Buying"), await wallet("Leaving")];
    app.chains.mock.injectDeposit(leaving.address, NATIVE, E18);
    await app.monitor.tick("mock");
    app.store.setKv(BOOK_KEY, [{ id: "x", chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }]);
    const row = { mode: "paper", status: "pending", chain: "mock", depositId: null, strategyId: null, parentId: null, assetIn: NATIVE } as const;
    app.store.transaction(() => {
      for (let i = 0; i < 250; i++)
        app.store.insertExecution({ ...row, kind: "manual_buy", walletId: buying.id, assetOut: mBTC, toAddress: null, amountIn: "1000" });
    });
    app.store.updateSettings({ killSwitch: true });
    const out = app.store.insertExecution({
      ...row,
      kind: "withdraw",
      walletId: leaving.id,
      assetOut: null,
      toAddress: COLD,
      amountIn: (E18 / 10n).toString(),
    })!;
    for (let i = 0; i < 20 && app.store.getExecution(out.id)!.status !== "confirmed"; i++) await app.executor.tick();
    expect(app.store.getExecution(out.id)!.status).toBe("confirmed");
    expect(app.store.executionsByStatus(["pending"])).toHaveLength(250);
  });
});

describe("a refill of the coin for fees", () => {
  it("comes out of the coin worth most, not the one with most base units", async () => {
    app.store.updateSettings({
      gasReserve: { ...app.store.getSettings().gasReserve, mock: "20000000000000000" },
      gasTopUp: { enabled: true, refillMultiple: 3 },
    });
    const w = await wallet("Two coins");
    app.chains.mock.injectDeposit(w.address, NATIVE, E18 / 1_000n);
    await app.monitor.tick("mock");
    const basket = await post<{ id: string }>("/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    await post("/api/strategies", {
      name: "S",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD, mETH],
      allocation: { mode: "basket", basketId: basket.id },
      schedule: { mode: "per_deposit" },
    });
    app.chains.mock.injectDeposit(w.address, mUSD, 1_000_000_000n); // $1000 in 6 decimals
    app.chains.mock.injectDeposit(w.address, mETH, (3n * E18) / 1_000n); // about $10 in 18
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const [refill] = app.store.listExecutions({ limit: 100, offset: 0 }).items.filter((e) => e.kind === "gas_topup");
    expect(refill?.assetIn).toBe(mUSD);
    expect(await app.prices.valueUsd("mock", mUSD, BigInt(refill!.amountIn))).toBeGreaterThan(10);
  });
});
