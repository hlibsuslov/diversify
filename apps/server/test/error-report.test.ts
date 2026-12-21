import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorReport, strategyHealth } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { type App, createApp } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { insertBridgeOp } from "../src/db/bridge-store.ts";

const [, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
let dir: string;
let app: App;
let server: FastifyInstance;
let strategyId: string;
let basketId: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-errors-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await app.catalog.ensure("mock", mBTC);
  await app.catalog.ensure("mock", mETH);
  app.store.insertWallet({ id: "w", chain: "mock", address: "0xabc", label: "w", role: "deposit", secret: null });
  basketId = app.store.saveBasket(null, {
    name: "B",
    chain: "mock",
    description: "",
    sector: "",
    items: [
      { token: mBTC, weightBps: 5_000 },
      { token: mETH, weightBps: 5_000 },
    ],
  }).id;
  strategyId = app.store.saveStrategy(null, "mock", {
    name: "Weekly",
    enabled: true,
    walletId: "w",
    triggerAssets: ["*"],
    percentBps: 5000,
    allocation: { mode: "basket", basketId },
    maxAssetsPerBuy: 1,
    schedule: { mode: "per_deposit" },
    minBatchUsd: null,
    maxFeePct: 2,
    feeLevel: "economy",
    minDepositUsd: null,
    minTradeUsd: null,
    maxTradeUsd: null,
    dailyCapUsd: null,
    slippageBps: 100,
    maxPriceImpactBps: 300,
    minLiquidityUsd: null,
    unavailableFunds: "keep",
    onClose: "ask",
    stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null },
    dex: "auto",
    destination: { mode: "hold" },
  } as never).id;
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function execution(status: "skipped" | "failed" | "confirmed" | "cancelled" | "pending", token: string, error: string | null, agoMs = 60_000, own = true) {
  const e = app.store.insertExecution({
    kind: own ? "auto_buy" : "manual_buy",
    mode: "live",
    status,
    chain: "mock",
    walletId: "w",
    depositId: null,
    strategyId: own ? strategyId : null,
    parentId: null,
    assetIn: "native",
    assetOut: token,
    amountIn: "100",
    toAddress: null,
    error,
  } as never)!;
  const at = new Date(Date.now() - agoMs).toISOString();
  app.store.db.prepare("UPDATE executions SET created_at = ?, updated_at = ? WHERE id = ?").run(at, at, e.id);
  return e;
}
async function report(query = "") {
  const res = await server.inject({ method: "GET", url: `/api/errors${query}` });
  expect(res.statusCode).toBe(200);
  return ErrorReport.parse(res.json());
}
const SLIPPAGE = 'Deferred: the price kept moving past the quote: Simulation failed (swap): {"InstructionError":[3,{"Custom":6001}]}; returned to the pot';

describe("GET /api/errors", () => {
  it("nothing failed: an empty list", async () => {
    execution("confirmed", mBTC, null);
    execution("cancelled", mBTC, "Cancelled by the owner");
    expect((await report()).codes).toEqual([]);
  });

  it("counts per code and strategy, with the chains, the token, the facts and what to do; the settings are untouched", async () => {
    for (let i = 1; i <= 3; i++) execution("skipped", mBTC, SLIPPAGE, i * 60_000);
    execution("failed", mETH, "Simulation failed (swap): SlippageToleranceExceeded", 10 * 60_000);
    execution("failed", mETH, 'On-chain failure (swap): {"InstructionError":[3,{"Custom":6020}]}', 5_000, false);
    const before = JSON.stringify(app.store.getStrategy(strategyId));

    const { codes } = await report();
    expect(codes.map((c) => [c.code, c.count, c.resolved])).toEqual([
      ["DVF-BUY-004", 4, false],
      ["DVF-TX-006", 1, false],
    ]);
    const own = codes[0]!.strategies[0]!;
    expect(own).toMatchObject({ strategyId, name: "Weekly", count: 4, chains: ["mock"] });
    expect(own.assets.map((a) => [a.token, a.count])).toEqual([
      [mBTC, 3],
      [mETH, 1],
    ]);
    expect(own.fixes[0]).toMatchObject({
      id: "raise_slippage",
      best: true,
      setting: { field: "slippageBps", current: 100, suggested: 150 },
      href: `/strategies?edit=${strategyId}&set=slippageBps&value=150`,
    });
    expect(own.fixes[1]).toMatchObject({ id: "replace_token", href: `/strategies/baskets?edit=${basketId}` });
    // The owner's own manual buy is listed, with no strategy to change.
    expect(codes[1]!.strategies).toMatchObject([{ strategyId: null, name: null, fixes: [] }]);
    expect(JSON.stringify(app.store.getStrategy(strategyId))).toBe(before);
  });

  it("an attempt that a later one made good is counted from its event, and shows as resolved", async () => {
    const e = execution("confirmed", mBTC, null, 0);
    app.bus.log("warn", "executor.retry", "Attempt 1 failed: Quote is older than 30 seconds; request a new one", { executionId: e.id });
    app.store.db.prepare("UPDATE executions SET updated_at = ? WHERE id = ?").run(new Date(Date.now() + 1_000).toISOString(), e.id);
    expect((await report()).codes).toMatchObject([{ code: "DVF-BUY-019", count: 1, resolved: true }]);
  });

  it("the row's error and the event of the same attempt are one failure", async () => {
    const e = execution("pending", mBTC, "Transaction expired before inclusion; retrying", 0);
    app.bus.log("warn", "executor.expired", "swap expired: 5Zm", { executionId: e.id });
    expect((await report()).codes).toMatchObject([{ code: "DVF-TX-004", count: 1 }]);
  });

  it("37 misses of one token for the same missing SOL are one problem with one fix", async () => {
    for (let i = 1; i <= 37; i++) execution("skipped", mBTC, "Balance is within the gas reserve (SOL)", i * 60_000);
    execution("confirmed", mETH, null, 1_000);
    const r = await report();
    expect(r.codes).toMatchObject([{ code: "DVF-FND-002", count: 37, resolved: false }]);
    expect(r.codes[0]!.strategies).toHaveLength(1);
    expect(r.codes[0]!.strategies[0]!.fixes).toMatchObject([{ id: "add_gas", best: true, href: "/wallets" }]);
    expect(strategyHealth(r, strategyId)).toHaveLength(1);
  });

  it("a vault locked for 10.5 hours counts the 19 operations it held, not the hours, with one fix", async () => {
    const wait = "Waiting for the vault to be unlocked: nothing can be signed while it is locked";
    const held = Array.from({ length: 19 }, (_, i) => execution("pending", i % 2 ? mBTC : mETH, wait, 60_000));
    for (let i = 0; i < 21; i++) app.bus.log("warn", "executor.vault_locked", `${wait}.`, { executionId: held[0]!.id });
    const r = await report();
    expect(r.codes).toMatchObject([{ code: "DVF-TX-001", count: 19 }]);
    expect(r.codes[0]!.strategies[0]!.fixes).toMatchObject([{ id: "unlock_vault", best: true }]);
  });

  it("a transfer that waits for the owner is its strategy's, and a delivered one settles an earlier failure", async () => {
    const op = (state: string, error: string | null, agoMs: number) => {
      const row = insertBridgeOp(app.store, {
        kind: "lane",
        strategyId,
        adapter: "relay",
        sourceChain: "ethereum",
        destChain: "bsc",
        sourceWalletId: "a",
        destWalletId: "b",
        recipient: `0x${"3".repeat(40)}`,
        sourceAsset: `0x${"4".repeat(40)}`,
        destAsset: `0x${"5".repeat(40)}`,
        amount: "1000000",
        plan: { adapter: "relay", speed: "standard", minFinalityThreshold: 2000, maxFee: "0", minReceive: "990000", buy: null, maxWaitSec: 1800 },
        createdBy: "policy",
      });
      app.store.db
        .prepare("UPDATE bridge_ops SET state = ?, error = ?, updated_at = ? WHERE id = ?")
        .run(state, error, new Date(Date.now() - agoMs).toISOString(), row.id);
    };
    op("FAILED", "Not started in time; nothing was sent", 60_000);
    expect((await report()).codes).toMatchObject([{ code: "DVF-BRG-009", resolved: false, strategies: [{ strategyId }] }]);
    op("DELIVERED", null, 1_000);
    expect((await report()).codes).toMatchObject([{ code: "DVF-BRG-009", resolved: true }]);
  });

  it("a later buy of the same token resolves it; another token's does not", async () => {
    execution("skipped", mBTC, SLIPPAGE, 60_000);
    execution("confirmed", mETH, null, 30_000);
    expect((await report()).codes[0]!.resolved).toBe(false);
    execution("confirmed", mBTC, null, 20_000);
    expect((await report()).codes[0]!.resolved).toBe(true);
  });

  it("keeps to the days and the strategy asked for", async () => {
    execution("skipped", mBTC, SLIPPAGE, 40 * 86_400_000);
    expect((await report()).codes).toEqual([]);
    expect((await report("?days=60")).codes).toHaveLength(1);
    expect((await report("?days=60&strategyId=other")).codes).toEqual([]);
    expect((await server.inject({ method: "GET", url: "/api/errors?days=0" })).statusCode).toBe(400);
  });

  it("a deleted or closed strategy keeps its history but gets no advice", async () => {
    execution("skipped", mBTC, SLIPPAGE);
    app.store.setStrategyLifecycle(strategyId, "archived");
    expect((await report()).codes[0]!.strategies[0]).toMatchObject({ name: "Weekly", fixes: [] });
  });

  it("answers a read key", async () => {
    const key = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } });
    const headers = { authorization: `Bearer ${(key.json() as { secret: string }).secret}` };
    expect((await server.inject({ method: "GET", url: "/api/errors", headers })).statusCode).toBe(200);
  });
});

describe("strategyHealth", () => {
  it("shows what repeats, with its best fix; one miss, or misses that waiting settles, show nothing", async () => {
    execution("skipped", mBTC, SLIPPAGE, 50_000);
    expect(strategyHealth(await report(), strategyId)).toEqual([]);
    execution("skipped", mBTC, SLIPPAGE, 40_000);
    expect(strategyHealth(await report(), strategyId)).toMatchObject([{ code: "DVF-BUY-004", count: 2, best: { id: "wait_retry" } }]);
    execution("confirmed", mBTC, null, 30_000);
    expect(strategyHealth(await report(), strategyId)).toEqual([]);
    // Settled every time, yet it keeps happening: a change is worth proposing.
    for (let i = 0; i < 3; i++) execution("skipped", mBTC, SLIPPAGE, 45_000 + i);
    expect(strategyHealth(await report(), strategyId)).toMatchObject([{ resolved: true, best: { id: "raise_slippage" } }]);
  });
});
