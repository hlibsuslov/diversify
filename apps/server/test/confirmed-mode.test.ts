import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type ConvertPreview, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";

// Everything a person confirms keeps the mode it was confirmed in: the executor never signs live what was not confirmed live
// (executor-guards.test.ts), and here every route that queues such an operation stores that mode.

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;

async function call<T = unknown>(method: string, url: string, body?: unknown) {
  const res = await server.inject({ method: method as "POST", url, payload: body as object });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(200);
  return res.json() as T;
}
const queued = (kind: ExecutionRow["kind"]) => app.store.listExecutions({ kind, limit: 10, offset: 0 }).items.map((e) => app.store.getExecution(e.id)!);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-confirmed-mode-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  await call("POST", "/api/vault/init", { password: PASSWORD });
  w = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
  app.chains.mock.injectDeposit(w.address, mUSD, 1_000_000_000n);
  await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe.each(["paper", "live"] as const)("confirmed in %s mode", (mode) => {
  beforeEach(() => {
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: mode });
  });

  it("a withdrawal", async () => {
    await call("POST", "/api/withdraw", { walletId: w.id, asset: mUSD, amount: "1000000", to: COLD, confirm: true });
    expect(queued("withdraw").map((e) => e.params.runMode)).toEqual([mode]);
  });

  it("a manual trade", async () => {
    await call("POST", "/api/trade/execute", { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: "50000000", confirm: true });
    expect(queued("manual_buy").map((e) => e.params.runMode)).toEqual([mode]);
  });

  it("a conversion", async () => {
    const p = await call<ConvertPreview>("POST", "/api/convert/preview", {
      walletId: w.id,
      asset: mBTC,
      to: { kind: "self" },
      inputs: [{ asset: mUSD, amount: "50000000" }],
    });
    expect(p.blockers).toEqual([]);
    await call("POST", "/api/convert/execute", { ...p.confirmation!, groupId: "group-abcdefgh", confirm: true, acknowledgeLive: true });
    expect(queued("manual_buy").map((e) => e.params.runMode)).toEqual([mode]);
  });

  it("an approved transfer between the owner's wallets", async () => {
    const to = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Savings" });
    const asked = await call<{ id: string }>("POST", "/api/transfer-requests", {
      fromWalletId: w.id,
      toWalletId: to.id,
      assets: [{ asset: mUSD, amount: "1000000" }],
    });
    await call("POST", `/api/transfer-requests/${asked.id}/approve`, { confirm: true });
    expect(queued("withdraw").map((e) => e.params.runMode)).toEqual([mode]);
  });

  it.each([
    ["sent", { action: "send", to: COLD }, "withdraw"],
    ["converted and sent", { action: "convert_send", asset: mBTC, to: { kind: "address", address: COLD } }, "manual_buy"],
  ] as const)("a closed strategy's money, %s", async (_name, pot, kind) => {
    const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Basket", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    const s = await call<Strategy>("POST", "/api/strategies", {
      name: "Stack",
      enabled: false,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.id },
    });
    app.store.addCredit({ id: "c-1", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "50000000" });
    await call("POST", `/api/strategies/${s.id}/close`, { pot, confirm: "CLOSE STRATEGY" });
    expect(queued(kind).map((e) => e.params.runMode)).toEqual([mode]);
  });
});
