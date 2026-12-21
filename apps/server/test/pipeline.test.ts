import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type FundingSource, type Strategy, type StrategyFundResult, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

const E18 = 10n ** 18n;
const [mUSD, mBTC, , , mRUG] = MOCK_TOKENS.map((t) => t.address);
const PASSWORD = "correct horse battery staple";

let dir: string;
let app: App;
let server: FastifyInstance;

async function boot(env: Record<string, string> = {}) {
  const config = loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", ...env });
  app = await createApp(config);
  server = await buildServer(app);
}

async function call<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(): Promise<Wallet> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  expect(res.status).toBe(200);
  // Gas money arrives before any strategy exists, so it triggers nothing.
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function basket(items: { token: string; weightBps: number }[], name = "Test basket"): Promise<string> {
  const res = await call<{ id: string }>("POST", "/api/baskets", { name, chain: "mock", items });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.id;
}

/** Strategy over a basket (default: 100% mBTC), spending every deposit right away. */
async function strategy(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const { targetToken, items, ...rest } = patch as { targetToken?: string; items?: { token: string; weightBps: number }[] };
  const basketId = await basket(items ?? [{ token: targetToken ?? mBTC!, weightBps: 10_000 }]);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "BTC stack",
    enabled: true,
    walletId,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId },
    ...rest,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Simulates a deposit, lets the scheduler spend pots, returns the executions that appeared. */
async function deposit(walletId: string, asset: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  const res = await call<{ id: string }>("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-test-"));
  await boot();
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("deposit → buy pipeline (simulator)", () => {
  it("buys the target with the configured share of a native deposit", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    expect(e?.status).toBe("pending");
    expect(e?.amountIn).toBe((1n * E18).toString()); // 50%

    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(BigInt(done.actualOut!)).toBeGreaterThan(0n);
    expect(done.txHash).toMatch(/^0x/);
    expect(await app.chains.mock.getBalance(w.address, mBTC!)).toBe(BigInt(done.actualOut!));
  });

  it("never processes the same deposit twice, even after a full rescan", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    await deposit(w.id, NATIVE, 2n * E18);
    app.store.setCursor(w.id, "0");
    await app.monitor.tick("mock");
    await app.monitor.tick("mock");
    expect(app.store.listDeposits({ limit: 100, offset: 0 }).total).toBe(2); // gas funding + one deposit
    expect(app.store.listExecutions({ limit: 100, offset: 0 }).total).toBe(1);
  });

  it("approves then swaps for token deposits", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, mUSD!, 1_000n * 10n ** 6n);
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(app.store.getExecution(e!.id)!.txs.map((t) => [t.label, t.state])).toEqual([
      ["approve", "confirmed"],
      ["swap", "confirmed"],
    ]);
  });

  it("forwards exactly what was bought to the destination address", async () => {
    const w = await setupWallet();
    const dest = "0x1111111111111111111111111111111111111111";
    const rejected = await call("POST", "/api/strategies", {
      name: "x",
      enabled: true,
      walletId: w.id,
      percentBps: 5000,
      allocation: { mode: "basket", basketId: await basket([{ token: mBTC!, weightBps: 10_000 }]) },
      destination: { mode: "forward", address: dest },
    });
    expect(rejected.status).toBe(400); // not in the address book yet
    expect((await call("POST", "/api/address-book", { chain: "mock", address: dest, label: "Cold wallet", password: PASSWORD })).status).toBe(200);
    await strategy(w.id, { destination: { mode: "forward", address: dest } });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const buy = await app.executor.drive(e!.id);
    const child = app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items[0]!;
    expect(child.parentId).toBe(buy.id);
    const fwd = await app.executor.drive(child.id);
    expect(fwd.status, fwd.error ?? "").toBe("confirmed");
    expect(await app.chains.mock.getBalance(dest, mBTC!)).toBe(BigInt(buy.actualOut!));
  });

  it("keeps deposits in the pot while the kill switch is on and spends them after", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    await call("POST", "/api/settings/kill-switch", { on: true, reason: "test" });
    expect(await deposit(w.id, NATIVE, 2n * E18)).toHaveLength(0);
    await call("POST", "/api/settings/kill-switch", { on: false });
    await app.scheduler.tick();
    const [e] = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });

  it("buys a token whose risk flags are all red: risk is the owner's call, not a gate", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    app.store.setTokenRisk("mock", mBTC!, {
      level: "high",
      flags: [
        { code: "freeze_authority", severity: "danger", message: "Freeze authority is set" },
        { code: "mint_authority", severity: "warn", message: "Mint authority is not renounced" },
      ],
      checkedAt: new Date().toISOString(),
    });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(BigInt(done.actualOut!)).toBeGreaterThan(0n);
  });

  it("does not turn back a flagged honeypot on its risk analysis; the simulation is what stops it", async () => {
    const w = await setupWallet();
    await strategy(w.id, { targetToken: mRUG });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(app.store.getToken("mock", mRUG!)?.risk?.level).toBe("high"); // analysed and stored, informational
    expect(done.error).not.toMatch(/high risk/);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/Simulation failed/);
  });

  it("defers to the pot when the price impact exceeds the strategy limit", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { percentBps: 10_000, maxPriceImpactBps: 100 });
    const [e] = await deposit(w.id, mUSD!, 200_000n * 10n ** 6n); // ~9% of the $2M pool
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/Price impact .* exceeds the 1\.00% limit; returned to the pot/);
    expect(await app.chains.mock.getBalance(w.address, mBTC!)).toBe(0n);
    const state = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state;
    expect(state.potUsd).toBeCloseTo(200_000, 0);
    await app.scheduler.tick();
    // The token is set aside with the reason; the money waits in the pot until its next check.
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/the pot's money is kept for .* until it can be bought/);
  });

  it("still buys when the price impact is within the strategy limit", async () => {
    const w = await setupWallet();
    await strategy(w.id, { percentBps: 10_000, maxPriceImpactBps: 100 });
    const [e] = await deposit(w.id, mUSD!, 1_000n * 10n ** 6n); // ~0.05% of the pool
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });

  it("never spends the gas reserve", async () => {
    const w = await setupWallet();
    await strategy(w.id, { percentBps: 10_000, triggerAssets: [NATIVE] }); // named explicitly: native is money to invest, not gas
    const [e] = await deposit(w.id, NATIVE, 2n * E18); // balance 3
    // Raised after the batch was planned: the planner leaves out what is under the reserve (swap-retry.test.ts), the executor checks again.
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (5n * E18).toString() } });
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/gas reserve/);
  });

  it("caps trades by USD limits", async () => {
    const w = await setupWallet();
    await strategy(w.id, { maxTradeUsd: 100 }); // 1 MOCK = $600
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(100, 0);
  });

  it("does not trigger on the token it accumulates (no buy loop)", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    expect(await deposit(w.id, mBTC!, 10n ** 8n)).toHaveLength(0);
  });

  it("re-broadcasts a signed transaction after a crash instead of signing again", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const mock = app.chains.mock;
    const broadcast = vi.spyOn(mock, "broadcast").mockRejectedValueOnce(new Error("socket hang up"));
    const sign = vi.spyOn(mock, "sign");
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)!.status).toBe("signed");

    // "Restart": a fresh process over the same database (the simulator chain state lives on).
    await server.close();
    app.stop();
    const chainState = mock;
    await boot();
    Object.assign(app.chains, { mock: chainState });
    (app.chains as unknown as { drivers: Map<string, unknown> }).drivers.set("mock", chainState);
    await app.vault.unlock(PASSWORD);
    app.executor.recover();
    app.store.updateExecution(e!.id, { nextAttemptAt: 0 });
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(sign).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(2);
  });
});

describe("pots, baskets and schedules", () => {
  const [, , mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address);
  const drain = async () => {
    for (const e of app.store.executionsByStatus(["pending"])) await app.executor.drive(e.id);
  };

  it("drift with one asset per buy spreads small deposits across the basket", async () => {
    const w = await setupWallet();
    await strategy(w.id, {
      items: [
        { token: mBTC!, weightBps: 5000 },
        { token: mETH!, weightBps: 3000 },
        { token: mDOGE!, weightBps: 2000 },
      ],
      rebalance: "drift",
      maxAssetsPerBuy: 1,
      percentBps: 10_000,
    });
    const bought: string[] = [];
    for (let i = 0; i < 4; i++) {
      const [e] = await deposit(w.id, mUSD!, 10n * 10n ** 6n); // $10 each
      expect(e?.kind).toBe("auto_buy");
      bought.push(e!.assetOut!);
      await drain();
    }
    // $40 into 50/30/20: BTC first, then the most underweight each time.
    expect(new Set(bought)).toEqual(new Set([mBTC, mETH, mDOGE]));
    expect(bought.filter((t) => t === mBTC)).toHaveLength(2);
  });

  it("weights mode splits one batch across all basket tokens", async () => {
    const w = await setupWallet();
    await strategy(w.id, {
      items: [
        { token: mBTC!, weightBps: 6000 },
        { token: mETH!, weightBps: 4000 },
      ],
      rebalance: "weights",
      maxAssetsPerBuy: 5,
      percentBps: 10_000,
    });
    const legs = await deposit(w.id, mUSD!, 100n * 10n ** 6n);
    expect(legs.map((l) => [l.assetOut, l.amountIn])).toEqual([
      [mBTC, "60000000"],
      [mETH, "40000000"],
    ]);
  });

  it("keeps a share in stablecoins instead of buying with everything", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, {
      items: [
        { token: mBTC!, weightBps: 8000 },
        { token: "cash", weightBps: 2000 },
      ],
      rebalance: "weights",
      maxAssetsPerBuy: 5,
      percentBps: 10_000,
    });
    // A stablecoin deposit: 80% buys BTC, 20% simply stays as mUSD.
    const stableLegs = await deposit(w.id, mUSD!, 100n * 10n ** 6n);
    expect(stableLegs.map((l) => [l.assetOut, l.amountIn])).toEqual([[mBTC, "80000000"]]);
    expect(app.store.cashHeldUsd(s.id)).toBeCloseTo(20, 1);
    // A native deposit: the cash share is converted to the chain's stablecoin.
    const nativeLegs = await deposit(w.id, NATIVE, 1n * E18);
    expect(nativeLegs.map((l) => l.assetOut).sort()).toEqual([mUSD, mBTC].sort());
  });

  it("accumulates until the pot reaches the threshold, then buys once", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { schedule: { mode: "threshold", minBatchUsd: 25 }, percentBps: 10_000 });
    expect(await deposit(w.id, mUSD!, 10n * 10n ** 6n)).toHaveLength(0);
    expect(await deposit(w.id, mUSD!, 10n * 10n ** 6n)).toHaveLength(0);
    const state = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state;
    expect(state.potUsd).toBeCloseTo(20, 1);
    expect(state.waitingReason).toMatch(/\$20\.00 of \$25\.00/);
    const legs = await deposit(w.id, mUSD!, 10n * 10n ** 6n);
    expect(legs).toHaveLength(1);
    expect(legs[0]!.amountIn).toBe((30n * 10n ** 6n).toString());
  });

  it("waits while the network fee is too large a share of the pot", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { maxFeePct: 1, percentBps: 10_000 });
    app.chains.mock.feeMultiplier = 100_000n; // fee ≈ $3.8 per swap
    expect(await deposit(w.id, mUSD!, 10n * 10n ** 6n)).toHaveLength(0);
    expect((await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.waitingReason).toMatch(/fee/);
    app.chains.mock.feeMultiplier = 1n;
    await app.scheduler.tick();
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(1);
  });

  it("refills gas from a token pot when the wallet runs low", async () => {
    const w = await setupWallet();
    await strategy(w.id, { percentBps: 10_000 });
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (2n * E18).toString() } }); // holds 1 MOCK < 2
    const legs = await deposit(w.id, mUSD!, 5_000n * 10n ** 6n);
    const topUp = legs.find((l) => l.kind === "gas_topup");
    expect(topUp?.assetOut).toBe(NATIVE);
    const done = await app.executor.drive(topUp!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(await app.chains.mock.getBalance(w.address, NATIVE)).toBeGreaterThan(1n * E18);
  });

  it("rotates baskets by period", async () => {
    const w = await setupWallet();
    const ai = await basket([{ token: mETH!, weightBps: 10_000 }], "AI");
    const memes = await basket([{ token: mDOGE!, weightBps: 10_000 }], "Memes");
    const anchor = new Date(Date.now() - 8 * 86_400_000).toISOString(); // started 8 days ago → week 2
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "Sector of the week",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      allocation: { mode: "rotation", period: "week", basketIds: [ai, memes], anchor },
    });
    expect(res.body.state.activeBasketId).toBe(memes);
    const [e] = await deposit(w.id, mUSD!, 10n * 10n ** 6n);
    expect(e?.assetOut).toBe(mDOGE);
  });

  it("spends the pot on demand with run-now", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } });
    await deposit(w.id, NATIVE, 1n * E18);
    const res = await call<{ executions: number }>("POST", `/api/strategies/${s.id}/run-now`);
    expect(res.body.executions).toBe(1);
  });

  it("tells the scheduler who forced a run: only the owner's may buy stock legs outside the US session", async () => {
    const { createHash } = await import("node:crypto");
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('rn', 'agent', 'admin', ?, ?)")
      .run(createHash("sha256").update("acr_runnow").digest("hex"), new Date().toISOString());
    const w = await setupWallet();
    const s = await strategy(w.id, { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } });
    const run = vi.spyOn(app.scheduler, "run");
    await deposit(w.id, NATIVE, 1n * E18);
    expect((await call("POST", `/api/strategies/${s.id}/run-now`)).status).toBe(200);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: s.id }), "owner", null);
    await deposit(w.id, NATIVE, 1n * E18);
    expect((await call("POST", `/api/strategies/${s.id}/run-now`, undefined, { authorization: "Bearer acr_runnow" })).status).toBe(200);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: s.id }), "agent", { keyId: "rn", mode: "paper" });
  });
});

describe("spending money already on the wallet", () => {
  const mUSD = MOCK_TOKENS[0]!.address;
  const weekly = { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } };
  const usd = (n: number) => BigInt(n) * 10n ** 6n;

  it("shows the free balance, keeps pot money reserved, and buys on demand", async () => {
    const w = await setupWallet();
    // Money that arrived before the strategy existed: on the wallet, promised to nobody.
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    await app.monitor.tick("mock");
    const s = await strategy(w.id, weekly);

    const before = await call<FundingSource[]>("GET", `/api/strategies/${s.id}/funding`);
    expect(before.body.find((f) => f.asset === mUSD)?.available).toBe(usd(100).toString());
    // The coin the strategy buys is never offered as a source.
    expect(before.body.some((f) => f.asset === MOCK_TOKENS[1]!.address)).toBe(false);

    const add = await call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: usd(40).toString(), runNow: false });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    expect(add.body.executions).toBe(0);
    const after = await call<FundingSource[]>("GET", `/api/strategies/${s.id}/funding`);
    expect(after.body.find((f) => f.asset === mUSD)?.available).toBe(usd(60).toString());

    const tooMuch = await call("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: usd(61).toString(), runNow: false });
    expect(tooMuch.status).toBe(400);

    const all = await call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: "max", runNow: true });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.added).toBe(usd(60).toString());
    expect(all.body.executions).toBeGreaterThan(0);
  });

  it("picks up deposits that arrived while the strategy was still off", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { enabled: false });
    app.chains.mock.injectDeposit(w.address, mUSD, usd(20));
    await app.monitor.tick("mock");
    expect(app.store.openCredits(s.id)).toHaveLength(0);
    const on = await call("PATCH", `/api/strategies/${s.id}`, { enabled: true });
    expect(on.status).toBe(200);
    const credits = app.store.db.prepare("SELECT amount FROM credits WHERE strategy_id = ?").all(s.id) as { amount: string }[];
    expect(credits.map((c) => c.amount)).toEqual([usd(10).toString()]); // 50% share of the $20 deposit
    // Switching off and on again never credits the same deposit twice.
    await call("PATCH", `/api/strategies/${s.id}`, { enabled: false });
    await call("PATCH", `/api/strategies/${s.id}`, { enabled: true });
    expect((app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id) as { n: number }).n).toBe(1);
  });

  it("keeps the money in the pot when the wallet has no gas, instead of dropping it", async () => {
    const w = await setupWallet();
    app.store.updateSettings({
      gasTopUp: { enabled: false, refillMultiple: 3 },
      gasReserve: { ...app.store.getSettings().gasReserve, mock: (100n * 10n ** 18n).toString() }, // holds 1 MOCK, far below
    });
    app.chains.mock.injectDeposit(w.address, mUSD, usd(20));
    await app.monitor.tick("mock");
    const s = await strategy(w.id, weekly);
    const res = await call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: "max", runNow: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const e of app.store.executionsByStatus(["pending"])) await app.executor.drive(e.id);
    const open = app.store.openCredits(s.id).reduce((n, c) => n + BigInt(c.amount), 0n);
    expect(open).toBe(usd(20));
  });

  it("treats a small coin transfer as gas money, not as a deposit to invest", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { ...weekly, triggerAssets: ["*"] });
    app.chains.mock.injectDeposit(
      w.address,
      NATIVE,
      (app.store.getSettings().gasReserve.mock ? BigInt(app.store.getSettings().gasReserve.mock!) : 10n ** 16n) * 2n,
    );
    await app.monitor.tick("mock");
    expect(app.store.openCredits(s.id)).toHaveLength(0);
  });

  it('never spends the chain\'s coin under "any token", whatever the amount: it pays the network fees', async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { ...weekly, triggerAssets: ["*"] });
    // 0.08 SOL was sent to pay fees and got bought with: far above five gas reserves.
    app.chains.mock.injectDeposit(w.address, NATIVE, 50n * 10n ** 18n);
    await app.monitor.tick("mock");
    expect(app.store.openCredits(s.id)).toHaveLength(0);
  });

  it("needs the master password to add a destination", async () => {
    await setupWallet();
    const addr = "0x3333333333333333333333333333333333333333";
    expect((await call("POST", "/api/address-book", { chain: "mock", address: addr, label: "X", password: "wrong password" })).status).toBe(401);
    expect((await call("POST", "/api/address-book", { chain: "mock", address: addr, label: "X" })).status).toBe(400);
    expect((await call("POST", "/api/address-book", { chain: "mock", address: addr, label: "X", password: PASSWORD })).status).toBe(200);
  });

  it("moves funds between own wallets, but never to an unknown address", async () => {
    const w = await setupWallet();
    const other = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Second" });
    expect(other.status).toBe(200);
    const ok = await call("POST", "/api/withdraw", { walletId: w.id, asset: NATIVE, amount: "1000", to: other.body.address, confirm: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const stranger = await call("POST", "/api/withdraw", {
      walletId: w.id,
      asset: NATIVE,
      amount: "1000",
      to: "0x2222222222222222222222222222222222222222",
      confirm: true,
    });
    expect(stranger.status).toBe(400);
    const self = await call("POST", "/api/withdraw", { walletId: w.id, asset: NATIVE, amount: "1000", to: w.address, confirm: true });
    expect(self.status).toBe(400);
    // A watch-only wallet is added without the master password, so it must never count as "own".
    const watched = "0x4444444444444444444444444444444444444444";
    expect((await call("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Not mine", address: watched })).status).toBe(200);
    const toWatched = await call("POST", "/api/withdraw", { walletId: w.id, asset: NATIVE, amount: "1000", to: watched, confirm: true });
    expect(toWatched.status).toBe(400);
  });

  it("refuses while the emergency stop is on", async () => {
    const w = await setupWallet();
    app.chains.mock.injectDeposit(w.address, mUSD, usd(10));
    await app.monitor.tick("mock");
    const s = await strategy(w.id, weekly);
    app.store.updateSettings({ killSwitch: true });
    const res = await call("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: "max", runNow: true });
    expect(res.status).toBe(409);
  });
});

describe("tokenized stocks", () => {
  const mETH = MOCK_TOKENS[2]!.address; // trades at ~$3,600 in the simulator
  // The issuer's price API gives no quote time: its quote counts as the share price only while the US session is open.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // a Wednesday, 10:00 in New York
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const asStock = (referencePriceUsd: number, halted = false) =>
    app.store.setTokenStock("mock", mETH, {
      provider: "xstocks",
      ticker: "METH",
      isin: null,
      halted,
      multiplier: null,
      referencePriceUsd,
      referenceAt: new Date().toISOString(),
    });

  it("buys when the DEX price is close to the share price", async () => {
    const w = await setupWallet();
    await strategy(w.id, { targetToken: mETH, percentBps: 10_000, stockRules: { tradingHours: "any", maxPremiumPct: 2 } });
    asStock(3600);
    const [e] = await deposit(w.id, mUSD!, 100n * 10n ** 6n);
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });

  it("returns the money to the pot when the premium is too high", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { targetToken: mETH, percentBps: 10_000, stockRules: { tradingHours: "any", maxPremiumPct: 2 } });
    asStock(3000); // DEX ~$3,600 → 20% premium
    const [e] = await deposit(w.id, mUSD!, 100n * 10n ** 6n);
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/above the share price/);
    const state = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state;
    expect(state.potUsd).toBeCloseTo(100, 0); // money is back in the pot
    await app.scheduler.tick();
    // The token is set aside with the reason; the money waits in the pot until its next check.
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/the pot's money is kept for .* until it can be bought/); // cooldown, no busy loop
  });

  it("never buys a halted stock", async () => {
    const w = await setupWallet();
    await strategy(w.id, { targetToken: mETH, percentBps: 10_000, stockRules: { tradingHours: "any", maxPremiumPct: 2 } });
    asStock(3600, true);
    const [e] = await deposit(w.id, mUSD!, 100n * 10n ** 6n);
    expect((await app.executor.drive(e!.id)).error).toMatch(/halted/);
  });
});

describe("signed-but-unsent transactions", () => {
  it("are parked, not broadcast, while the kill switch is on", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const broadcast = vi.spyOn(app.chains.mock, "broadcast").mockRejectedValueOnce(new Error("socket hang up"));
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)!.status).toBe("signed");

    app.store.updateSettings({ killSwitch: true });
    app.store.updateExecution(e!.id, { nextAttemptAt: 0 });
    await app.executor.drive(e!.id, 3);
    const parked = app.store.getExecution(e!.id)!;
    expect(parked.status).toBe("signed");
    expect(parked.error).toMatch(/emergency stop/);
    expect(broadcast).toHaveBeenCalledTimes(1);

    app.store.updateSettings({ killSwitch: false });
    app.store.updateExecution(e!.id, { nextAttemptAt: 0 });
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });
});

describe("safety switches", () => {
  it("lets a key turn the emergency stop on, never off: resuming spending is the owner's, and so is the trading mode", async () => {
    const { createHash } = await import("node:crypto");
    for (const scope of ["control", "admin"] as const) {
      app.store.db
        .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(`k-${scope}`, scope, scope, createHash("sha256").update(`acr_${scope}`).digest("hex"), new Date().toISOString());
      const auth = { authorization: `Bearer acr_${scope}` };
      expect((await call("POST", "/api/settings/kill-switch", { on: true, reason: "test" }, auth)).status, `${scope}: on`).toBe(200);
      expect(app.store.getSettings().killSwitch).toBe(true);
      const off = await call<{ error: string }>("POST", "/api/settings/kill-switch", { on: false }, auth);
      expect(off.status, `${scope}: off`).toBe(403);
      expect(off.body.error).toBe("owner_required");
      expect(app.store.getSettings().killSwitch).toBe(true);
      for (const mode of ["live", "paper"] as const)
        expect(
          (await call("POST", "/api/settings/trading-mode", { mode, confirmPhrase: "I understand real funds will be spent" }, auth)).status,
          `${scope}: ${mode}`,
        ).toBe(403);
    }
    // The owner turns it off.
    expect((await call("POST", "/api/settings/kill-switch", { on: false })).status).toBe(200);
    expect(app.store.getSettings().killSwitch).toBe(false);
  });

  it("refuses a gas reserve of 0, which would let a buy spend the wallet's last coin", async () => {
    expect((await call("PATCH", "/api/settings", { gasReserve: { mock: "0" } })).status).toBe(400);
    expect((await call("PATCH", "/api/settings", { gasReserve: { mock: "1000" } })).status).toBe(200);
    expect(app.store.getSettings().gasReserve.mock).toBe("1000");
  });

  it("refuses live mode unless the environment allows it", async () => {
    const res = await call<{ error: string }>("POST", "/api/settings/trading-mode", { mode: "live", confirmPhrase: "I understand real funds will be spent" });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("live_disabled");
  });

  it("requires the exact confirmation phrase when live is allowed", async () => {
    await server.close();
    app.stop();
    await boot({ DIVERSIFY_ALLOW_LIVE: "true" });
    await call("POST", "/api/vault/init", { password: PASSWORD });
    expect((await call("POST", "/api/settings/trading-mode", { mode: "live", confirmPhrase: "yes" })).status).toBe(400);
    expect((await call("POST", "/api/settings/trading-mode", { mode: "live", confirmPhrase: "I understand real funds will be spent" })).status).toBe(200);
  });

  it("vault rejects a wrong password and binds ciphertexts to their wallet", async () => {
    await call("POST", "/api/vault/init", { password: PASSWORD });
    const sealed = app.vault.encrypt(new Uint8Array([1, 2, 3]), "wallet:a");
    await expect(app.vault.withSecret(sealed, "wallet:b", () => 1)).rejects.toThrow();
    expect(await app.vault.withSecret(sealed, "wallet:a", (s) => [...s])).toEqual([1, 2, 3]);
    app.vault.lock();
    await expect(app.vault.unlock("wrong password here")).rejects.toThrow(/Wrong master password/);
  });
});

describe("wallet sign-in", () => {
  beforeEach(async () => {
    await server.close();
    app.stop();
    await boot({ DIVERSIFY_AUTH: "wallet" });
  });

  it("cannot be bypassed with percent-encoded paths, absolute-form targets or a foreign Host", async () => {
    for (const url of ["/%61pi/wallets", "/api/%77allets", "/%61pi/settings", "/api/vault/st%61tus", "/api/wallets/x/r%65veal"]) {
      expect((await call("GET", url)).status, url).toBe(401);
    }
    expect((await call("POST", "/%61pi/settings/kill-switch", { on: false })).status).toBe(401);
    expect((await server.inject({ method: "GET", url: "/api/overview", headers: { host: "evil.example" } })).statusCode).toBe(421);
  });

  it("protects the API and lets the first wallet with the setup code become owner", async () => {
    expect((await call("GET", "/api/overview")).status).toBe(401);
    const code = app.auth.issueSetupCode()!;
    const account = privateKeyToAccount(generatePrivateKey());

    const signIn = async (setupCode?: string) => {
      const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: account.address });
      const signature = await account.signMessage({ message: ch.body.message });
      return server.inject({
        method: "POST",
        url: "/api/auth/verify",
        payload: { kind: "evm", address: account.address, message: ch.body.message, signature, setupCode },
      });
    };

    expect((await signIn("WRONG-CODE")).statusCode).toBe(401);
    const ok = await signIn(code);
    expect(ok.statusCode).toBe(200);
    const cookie = ok.cookies.find((c) => c.name === "diversify_session")!;
    expect(cookie.httpOnly).toBe(true);
    const overview = await call("GET", "/api/overview", undefined, { cookie: `diversify_session=${cookie.value}` });
    expect(overview.status).toBe(200);

    // A second wallet is not an owner.
    const other = privateKeyToAccount(generatePrivateKey());
    const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: other.address });
    const res = await server.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: { kind: "evm", address: other.address, message: ch.body.message, signature: await other.signMessage({ message: ch.body.message }) },
    });
    expect(res.statusCode).toBe(401);
  });

  it("accepts the session cookie from before the rename, moves it to the new name, and logout clears both", async () => {
    const code = app.auth.issueSetupCode()!;
    const account = privateKeyToAccount(generatePrivateKey());
    const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: account.address });
    const signature = await account.signMessage({ message: ch.body.message });
    const ok = await server.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: { kind: "evm", address: account.address, message: ch.body.message, signature, setupCode: code },
    });
    const token = ok.cookies.find((c) => c.name === "diversify_session")!.value;

    // A browser signed in under 0.2 holds the session as accrue_session.
    const res = await server.inject({ method: "GET", url: "/api/overview", headers: { cookie: `accrue_session=${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === "diversify_session")).toMatchObject({ value: token, httpOnly: true, sameSite: "Strict", path: "/" });
    const dropped = res.cookies.find((c) => c.name === "accrue_session")!;
    expect(dropped.value).toBe("");
    expect(dropped.expires!.getTime()).toBeLessThan(Date.now());
    // Under the new name it is a normal session: nothing more to move.
    const again = await server.inject({ method: "GET", url: "/api/overview", headers: { cookie: `diversify_session=${token}` } });
    expect(again.statusCode).toBe(200);
    expect(again.cookies).toEqual([]);
    // An unknown token under the old name is no session.
    const forged = await server.inject({ method: "GET", url: "/api/overview", headers: { cookie: "accrue_session=forged" } });
    expect(forged.statusCode).toBe(401);
    expect(forged.cookies).toEqual([]);

    const out = await server.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: `accrue_session=${token}; diversify_session=${token}` } });
    expect(out.statusCode).toBe(200);
    expect(out.cookies.map((c) => [c.name, c.value]).sort()).toEqual([
      ["accrue_session", ""],
      ["diversify_session", ""],
    ]);
    expect((await call("GET", "/api/overview", undefined, { cookie: `diversify_session=${token}` })).status).toBe(401);
    expect((await call("GET", "/api/overview", undefined, { cookie: `accrue_session=${token}` })).status).toBe(401);
  });

  it("limits API keys to their scope", async () => {
    const { createHash } = await import("node:crypto");
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('k', 'mcp', 'read', ?, ?)")
      .run(createHash("sha256").update("acr_test").digest("hex"), new Date().toISOString());
    const auth = { authorization: "Bearer acr_test" };
    expect((await call("GET", "/api/overview", undefined, auth)).status).toBe(200);
    expect((await call("POST", "/api/settings/kill-switch", { on: true }, auth)).status).toBe(403);
    expect((await call("PATCH", "/api/settings", { maxDepositAgeSec: 600 }, auth)).status).toBe(403);
  });

  it("lets an admin key configure, but never touch keys, live mode, withdrawals or the address book", async () => {
    const { createHash } = await import("node:crypto");
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('a', 'agent', 'admin', ?, ?)")
      .run(createHash("sha256").update("acr_admin").digest("hex"), new Date().toISOString());
    const auth = { authorization: "Bearer acr_admin" };
    expect((await call("PATCH", "/api/settings", { maxDepositAgeSec: 600 }, auth)).status).toBe(200);
    expect((await call("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] }, auth)).status).toBe(200);
    for (const [method, url, body] of [
      ["POST", "/api/vault/seed/reveal", { password: "x" }],
      ["POST", "/api/wallets/any/reveal", { password: "x" }],
      ["POST", "/api/settings/trading-mode", { mode: "live", confirmPhrase: "I understand real funds will be spent" }],
      ["POST", "/api/withdraw", { walletId: "w", asset: "native", amount: "1", to: "0x1111111111111111111111111111111111111111", confirm: true }],
      ["POST", "/api/address-book", { chain: "mock", address: "0x1111111111111111111111111111111111111111", label: "evil" }],
      ["POST", "/api/api-keys", { name: "more", scope: "admin" }],
      ["DELETE", "/api/wallets/any", undefined],
      ["POST", "/api/api-key%73", { name: "more", scope: "admin" }],
      ["POST", "/api/withdr%61w", { walletId: "w", asset: "native", amount: "1", to: "0x1111111111111111111111111111111111111111", confirm: true }],
      ["POST", "/api/address-b%6Fok", { chain: "mock", address: "0x1111111111111111111111111111111111111111", label: "evil", password: "x" }],
      ["POST", "/api/settings/tr%61ding-mode", { mode: "live", confirmPhrase: "I understand real funds will be spent" }],
      ["POST", "/%61pi/vault/lock", {}],
    ] as const) {
      expect((await call(method, url, body, auth)).status, `${method} ${url}`).toBe(403);
    }
  });
});
