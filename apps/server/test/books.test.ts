import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASH, NATIVE, REPAIR_CONFIRMATION, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { walletResiduals } from "../src/engine/residuals.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow, TxRecord } from "../src/db/store.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { PASSWORD } from "./vault/helpers.ts";

// The identity of engine/reconcile.ts on the ways an operation can end: each case failed before its fix.

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;
let s: Strategy;

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-books-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await call("POST", "/api/vault/init", { password: PASSWORD });
  w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  const basket = (await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] })).body;
  s = (
    await call<Strategy>("POST", "/api/strategies", {
      name: "Books",
      enabled: false,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: ["*", NATIVE],
      allocation: { mode: "basket", basketId: basket.id },
    })
  ).body;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const expiredSwap = (hash = `0x${"e1".repeat(32)}`): TxRecord => ({
  label: "swap",
  signed: { hash, raw: "0x", validity: { nonce: 1 } },
  state: "expired",
  sentAt: Date.now() - 3_600_000,
});

/** A pot of `amount` mUSD spent whole by one batch buy, which ended as `patch` says. */
function buy(amount: bigint, patch: { status: ExecutionRow["status"]; txs?: TxRecord[]; params?: Record<string, unknown> }): ExecutionRow {
  app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: amount.toString(), note: "From wallet balance" });
  const batchId = `b-${Math.random()}`;
  app.store.consumeCredits(
    app.store.openCredits(s.id).map((c) => c.id),
    batchId,
  );
  app.store.insertBatch({ id: batchId, strategyId: s.id, basketId: null as never, totalUsd: null, plan: { legs: [], simulated: false } as never });
  const e = app.store.insertExecution({
    kind: "auto_buy",
    mode: "live",
    status: "pending",
    chain: "mock",
    walletId: w.id,
    depositId: null,
    strategyId: s.id,
    parentId: null,
    batchId,
    assetIn: mUSD,
    assetOut: mBTC,
    amountIn: amount.toString(),
    toAddress: null,
    params: { potAmountIn: amount.toString(), ...patch.params },
  })!;
  return app.store.updateExecution(e.id, { status: patch.status, txs: patch.txs ?? [] });
}
const ledger = (asset = mUSD) => reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === asset)!;

describe("the books after an expired swap", () => {
  it("agree once the owner's repair returned its money, and the buy is no longer listed", async () => {
    const e = buy(usd(10), { status: "failed", txs: [expiredSwap()] });
    expect(reconcileStrategy(app.store, s.id)!.uncertain).toHaveLength(1);
    const res = await call<{ applied: number }>("POST", "/api/diagnostics/reconciliation/repair", {
      executionIds: [e.id],
      expiredVerified: [e.id],
      confirm: REPAIR_CONFIRMATION,
    });
    expect(res.body.applied).toBe(1);
    expect(ledger()).toMatchObject({ available: usd(10).toString(), inFlight: "0", unexplained: "0" });
    expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, uncertain: [] });
  });

  it("return it to the wallet, not to a pot nothing spends, when the strategy is archived", async () => {
    const e = buy(usd(10), { status: "cancelled", txs: [expiredSwap()] });
    app.store.setStrategyLifecycle(s.id, "archived");
    await call("POST", "/api/diagnostics/reconciliation/repair", { executionIds: [e.id], expiredVerified: [e.id], confirm: REPAIR_CONFIRMATION });
    expect(ledger()).toMatchObject({ available: "0", released: usd(10).toString(), inFlight: "0", unexplained: "0" });
  });

  it("count what the wallet did not hold once, not as in flight too", () => {
    buy(usd(10), { status: "failed", txs: [expiredSwap()], params: { unbackedAmount: usd(4).toString() } });
    expect(ledger()).toMatchObject({ unbacked: usd(4).toString(), inFlight: usd(6).toString(), unexplained: "0" });
  });

  it("the same while the buy still runs", () => {
    buy(usd(10), { status: "quoted", params: { unbackedAmount: usd(4).toString() } });
    expect(ledger()).toMatchObject({ unbacked: usd(4).toString(), inFlight: usd(6).toString(), unexplained: "0" });
  });

  it("its money is not offered as free while nobody knows whether the swap landed", async () => {
    app.chains.mock.injectDeposit(w.address, mUSD, usd(10));
    const e = buy(usd(10), { status: "failed", txs: [expiredSwap()] });
    const free = async () => (await walletResiduals(app, app.store.getWallet(w.id)!)).assets.find((a) => a.asset === mUSD)!.free;
    expect(await free()).toBe("0");
    app.store.updateExecution(e.id, { txs: [] }); // never signed anything: an ordinary failure claims nothing here
    expect(await free()).toBe(usd(10).toString());
  });
});

describe("the books of a batch that held its stablecoin share", () => {
  it("count the held share once: it is back in the pot, not kept as cash", () => {
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: usd(10).toString(), note: "From wallet balance" });
    app.store.consumeCredits(
      app.store.openCredits(s.id).map((c) => c.id),
      "b-held",
    );
    const leg = { currentWeightBps: null, targetWeightBps: 5_000, shareBps: 5_000 };
    app.store.insertBatch({
      id: "b-held",
      strategyId: s.id,
      basketId: null as never,
      totalUsd: 10,
      plan: {
        legs: [
          { token: CASH, ...leg },
          { token: mBTC, ...leg },
        ],
        simulated: false,
        pot: { [mUSD]: usd(10).toString() },
        held: [CASH, mBTC],
      } as never,
    });
    for (const token of [CASH, mBTC])
      app.store.addCredit({
        strategyId: s.id,
        walletId: w.id,
        depositId: null,
        asset: mUSD,
        amount: usd(5).toString(),
        note: "Kept",
        reservedFor: token,
        sourceBatchId: "b-held",
      });
    expect(ledger()).toMatchObject({ available: usd(10).toString(), cashKept: "0", unexplained: "0" });
  });
});
