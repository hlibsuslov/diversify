import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  batchFees,
  legDelivery,
  NATIVE,
  StepTiming,
  type ActivityFeedPage,
  type ActivityTrace,
  type Execution,
  type Strategy,
  type StrategyFundResult,
  type Wallet,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { LIQUIDITY_PACE_MS, markSliceBought } from "../src/engine/liquidity-pace.ts";
import { loadConfig } from "../src/config.ts";

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const usd = (n: number) => BigInt(n) * 10n ** 6n;

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(
  method: "GET" | "POST" | "PATCH",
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
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18); // gas money, before any strategy exists
  await app.monitor.tick("mock");
  return res.body;
}

async function addDestination(label = "Cold wallet"): Promise<void> {
  const res = await call("POST", "/api/address-book", { chain: "mock", address: COLD, label, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** A two-token basket strategy that spends everything it is given at once. */
async function strategy(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Majors",
    chain: "mock",
    items: [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ],
  });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Majors stack",
    enabled: true,
    walletId,
    percentBps: 10_000,
    allocation: { mode: "basket", basketId: basket.body.id },
    rebalance: "weights",
    maxAssetsPerBuy: 5,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Simulates a deposit and lets the scheduler spend it; returns the deposit's tx hash and the buys created. */
async function deposit(walletId: string, asset: string, amount: bigint): Promise<{ txHash: string; buys: Execution[] }> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  const res = await call<{ txHash: string }>("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await app.scheduler.tick();
  const buys = app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
  return { txHash: res.body.txHash, buys };
}

const trace = async (id: string) => (await call<ActivityTrace>("GET", `/api/activity/trace/${id}`)).body;
const feed = async (query = "") => (await call<ActivityFeedPage>("GET", `/api/activity/feed${query}`)).body;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-trace-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("activity trace: deposit → batch → buys → forwards", () => {
  it("calls a deposit on the simulator chain simulated, in the answer that makes it and in the list, and still spends it there", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const made = await call<{ id: string; simulated: boolean }>("POST", "/api/deposits/simulate", { walletId: w.id, asset: mUSD, amount: usd(100).toString() });
    expect(made.body.simulated).toBe(true);
    const list = await call<{ items: { id: string; simulated: boolean }[] }>("GET", "/api/deposits");
    expect(list.body.items.find((d) => d.id === made.body.id)?.simulated).toBe(true);
    // To the engine the simulator's money is real on its chain: the buys are signed and settled there.
    expect(app.store.getDeposit(made.body.id)?.simulated).toBe(false);
  });

  it("carries the median time of the batch's buys and forwards, step by step", async () => {
    const w = await setupWallet();
    await addDestination();
    await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));
    expect((await trace(buys[0]!.id)).timing).toBeNull();
    for (const b of buys) await app.executor.drive(b.id);
    for (const f of app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items) await app.executor.drive(f.id);

    const t = await trace(buys[0]!.id);
    expect(t.timing).toMatchObject({ buys: 2, forwards: 2, buy: { total: expect.any(Number) }, forward: { total: expect.any(Number) } });
    const events = app.store.listEvents({ type: "executor.timing", limit: 10 });
    expect(events).toHaveLength(4);
    for (const e of events) {
      expect(e).toMatchObject({ level: "debug", data: { batchId: buys[0]!.batchId } });
      // One transaction's phases and waits add up to its total (medians across several need not).
      const m = StepTiming.parse(e.data?.timing);
      expect(m.quote + m.simulate + m.sign + m.send + m.confirm + m.tick + m.retry + m.other).toBe(m.total);
    }
  });

  it("links the deposit, the batch, every buy and every forward", async () => {
    const w = await setupWallet();
    await addDestination();
    const s = await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { txHash, buys } = await deposit(w.id, mUSD, usd(100));
    expect(buys.map((b) => b.assetOut).sort()).toEqual([mBTC, mETH].sort());
    for (const b of buys) await app.executor.drive(b.id);
    const queued = app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items;
    expect(queued).toHaveLength(2);
    for (const f of queued) expect((await app.executor.drive(f.id)).status).toBe("confirmed");
    const forwards = app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items;

    const t = await trace(buys[0]!.id);

    expect(t.sources).toHaveLength(1);
    expect(t.sources[0]).toMatchObject({ kind: "deposit", asset: mUSD, amount: usd(100).toString() });
    expect(t.sources[0]!.deposit).toMatchObject({ txHash, asset: mUSD, symbol: "mUSD", simulated: true });
    expect(t.sources[0]!.usdValue).toBeCloseTo(100, 1);

    expect(t.batch).toMatchObject({
      id: buys[0]!.batchId,
      strategyId: s.id,
      strategyName: "Majors stack",
      basketName: "Majors",
      walletLabel: "Deposits",
      chain: "mock",
      simulated: false,
    });
    expect(t.batch.totalUsd).toBeCloseTo(100, 1);
    expect(t.batch.plan.legs.map((l) => [l.asset, l.shareBps])).toEqual([
      [mBTC, 6000],
      [mETH, 4000],
    ]);

    const buyLegs = t.legs.filter((l) => l.execution.kind === "auto_buy");
    expect(buyLegs.map((l) => l.execution.id).sort()).toEqual(buys.map((b) => b.id).sort());
    for (const leg of buyLegs) {
      expect(leg.execution).toMatchObject({ status: "confirmed", assetIn: mUSD, dex: "mock" });
      expect(leg.execution.txHash).toMatch(/^0x/);
      expect(leg.priceUsd).toBeGreaterThan(0);
      const fwd = forwards.find((f) => f.parentId === leg.execution.id)!;
      expect(leg.delivery).toMatchObject({ state: "delivered", mode: "forward", address: COLD, label: "Cold wallet" });
      expect(leg.delivery.execution).toMatchObject({ id: fwd.id, kind: "forward", status: "confirmed", txHash: fwd.txHash, assetIn: leg.execution.assetOut });
    }
    expect(t.legs.find((l) => l.execution.assetOut === mBTC)!.priceUsd).toBeCloseTo(97_000, -3);
    expect(t.health).toBe("completed");
    // What the batch paid: two approvals and swaps, and both transfers, against the $100 it bought.
    const paid = [...buyLegs.map((l) => l.execution), ...forwards].reduce((n, e) => n + e.feeUsd!, 0);
    expect(paid).toBeGreaterThan(0);
    expect(t.fees).toEqual({ paidUsd: expect.closeTo(paid, 9), boughtUsd: expect.closeTo(100, 1), pct: expect.closeTo(paid, 2) });

    // The same story from the batch, from a buy, and from a forward.
    expect(await trace(t.batch.id)).toEqual(t);
    expect(await trace(forwards[0]!.id)).toEqual(t);
  });

  it("shows each stage while the money is still moving", async () => {
    const w = await setupWallet();
    await addDestination();
    await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));

    let t = await trace(buys[0]!.id);
    expect(t.health).toBe("in_progress");
    expect(t.legs.map((l) => l.delivery.state)).toEqual(["waiting", "waiting"]);

    for (const b of buys) await app.executor.drive(b.id);
    t = await trace(buys[0]!.id);
    expect(t.legs.map((l) => l.delivery.state)).toEqual(["in_transit", "in_transit"]);
    expect(t.legs.every((l) => l.delivery.execution?.status === "pending")).toBe(true);
    expect(t.health).toBe("in_progress");

    const forwards = app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items;
    app.store.updateExecution(forwards[0]!.id, { status: "failed", error: "RPC down" });
    app.store.updateExecution(forwards[1]!.id, { status: "cancelled", error: "Cancelled by operator" });
    t = await trace(buys[0]!.id);
    expect(t.legs.map((l) => [l.delivery.state, l.delivery.reason]).sort()).toEqual([
      ["cancelled", "Cancelled by operator"],
      ["failed", "RPC down"],
    ]);
    expect(t.health).toBe("partial");
  });

  it("says the tokens were kept on the strategy wallet when there is no destination", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    for (const b of buys) await app.executor.drive(b.id);
    const t = await trace(buys[0]!.id);
    for (const leg of t.legs) {
      expect(leg.delivery).toMatchObject({ state: "kept", mode: "hold", label: "Deposits", address: w.address, execution: null });
    }
    expect(t.health).toBe("completed");
  });

  it("keeps a buy that never happened out of the delivered count", async () => {
    const w = await setupWallet();
    await addDestination();
    await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));
    for (const b of buys) app.store.updateExecution(b.id, { status: "failed", error: "No route" });
    const t = await trace(buys[0]!.id);
    expect(t.legs.map((l) => [l.delivery.state, l.delivery.reason])).toEqual([
      ["cancelled", "No route"],
      ["cancelled", "No route"],
    ]);
    expect(t.health).toBe("failed");
  });
});

describe("activity trace: what funded the batch", () => {
  it("adds up several deposits that waited in the pot for one batch", async () => {
    const w = await setupWallet();
    await strategy(w.id, { schedule: { mode: "threshold", minBatchUsd: 25 } });
    const first = await deposit(w.id, mUSD, usd(10));
    const second = await deposit(w.id, mUSD, usd(10));
    const third = await deposit(w.id, mUSD, usd(10));
    expect(first.buys.length + second.buys.length).toBe(0);
    const t = await trace(third.buys[0]!.id);
    expect(t.sources.map((s) => s.deposit?.txHash).sort()).toEqual([first.txHash, second.txHash, third.txHash].sort());
    expect(t.batch.totalUsd).toBeCloseTo(30, 1);
  });

  it("names money that was already on the wallet", async () => {
    const w = await setupWallet();
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    await app.monitor.tick("mock");
    const s = await strategy(w.id, { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } });
    const res = await call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: usd(40).toString(), runNow: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const buy = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items[0]!;
    const t = await trace(buy.id);
    expect(t.sources).toHaveLength(1);
    expect(t.sources[0]).toMatchObject({ kind: "wallet", asset: mUSD, amount: usd(40).toString(), deposit: null, returnedFrom: null, reason: null });
    expect(t.sources[0]!.usdValue).toBeCloseTo(40, 1);
  });

  it("explains money that came back from a buy that was held back", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { maxPriceImpactBps: 100 });
    const heldBack = (await deposit(w.id, mUSD, usd(200_000))).buys; // far too big for the mock pool
    for (const b of heldBack) expect((await app.executor.drive(b.id)).status).toBe("skipped");
    const skipped = await trace(heldBack[0]!.id);
    expect(skipped.health).toBe("stopped");
    expect(skipped.legs[0]!.execution.error).toMatch(/returned to the pot/);

    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    app.store.db.exec("DELETE FROM asset_status"); // the token held back is checked again
    await app.scheduler.run(app.store.getStrategy(s.id)!, "owner");
    const retry = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items.find((e) => e.batchId !== heldBack[0]!.batchId)!;
    const t = await trace(retry.id);
    expect(t.sources.length).toBeGreaterThan(0);
    for (const source of t.sources) {
      expect(source.kind).toBe("returned");
      expect(heldBack.map((b) => b.id)).toContain(source.returnedFrom);
      expect(source.reason).toMatch(/^Price impact .* exceeds the 1\.00% limit$/);
      expect(source.deposit).toBeNull();
    }
  });
});

describe("activity trace: errors and access", () => {
  it("answers 404 for an unknown id and for a transaction with no batch", async () => {
    const w = await setupWallet();
    expect((await call("GET", "/api/activity/trace/nope")).status).toBe(404);
    const manual = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    const res = await call<{ error: string }>("GET", `/api/activity/trace/${manual.body.id}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("no_batch");
  });

  it("is a plain read: a read-scope API key can use it", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('k', 'mcp', 'read', ?, ?)")
      .run(createHash("sha256").update("acr_read").digest("hex"), new Date().toISOString());
    const auth = { authorization: "Bearer acr_read" };
    expect((await call("GET", `/api/activity/trace/${buys[0]!.id}`, undefined, auth)).status).toBe(200);
    expect((await call("GET", "/api/activity/feed", undefined, auth)).status).toBe(200);
  });
});

describe("activity feed", () => {
  it("shows a batch once, with its deposit inside it, next to what has no batch", async () => {
    const w = await setupWallet(); // its gas deposit funds nothing
    await addDestination();
    const s = await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));
    for (const b of buys) await app.executor.drive(b.id);
    const manual = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
    });

    const all = await feed();
    expect(all.items.map((i) => i.kind).sort()).toEqual(["batch", "deposit", "execution"]);
    const batch = all.items.find((i) => i.kind === "batch")!;
    if (batch.kind !== "batch") throw new Error("unreachable");
    expect(batch.batch).toMatchObject({
      id: buys[0]!.batchId,
      strategyId: s.id,
      strategyName: "Majors stack",
      health: "in_progress",
      gasTopUp: false,
      buys: { total: 2, confirmed: 2 },
      sources: [{ kind: "deposit", asset: mUSD, amount: usd(100).toString(), count: 1 }],
      delivery: { mode: "forward", address: COLD, label: "Cold wallet", inTransit: 2, delivered: 0 },
    });
    expect(batch.batch.tokens.sort()).toEqual([mBTC, mETH].sort());
    // The gas deposit is its own row; the simulated deposit is not repeated beside its batch.
    const standalone = all.items.find((i) => i.kind === "deposit");
    expect(standalone?.kind === "deposit" && standalone.deposit.asset).toBe(NATIVE);
    expect(all.items.find((i) => i.kind === "execution")).toMatchObject({ execution: { id: manual.body.id, kind: "manual_buy" } });
    expect(all.total).toBe(3);

    for (const f of app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items) await app.executor.drive(f.id);
    const done = (await feed()).items.find((i) => i.kind === "batch");
    expect(done?.kind === "batch" && done.batch).toMatchObject({ health: "completed", delivery: { delivered: 2, inTransit: 0 } });
  });

  it("carries how a running batch goes: bought vs left, and what it waits for", async () => {
    const w = await setupWallet();
    await addDestination();
    await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));
    const progress = async () => {
      const item = (await feed()).items.find((i) => i.kind === "batch");
      return item?.kind === "batch" ? item.batch.progress : undefined;
    };

    expect(await progress()).toMatchObject({ total: 2, bought: 0, left: 2, finishedAt: null, wait: { reason: "buying" } });

    // The executor's retry time is the server's own: a buy put off by a rate limit says so, and until when.
    const retryAt = Date.now() + 60_000;
    app.store.db
      .prepare("UPDATE executions SET next_attempt_at = ?, error = ? WHERE batch_id = ?")
      .run(retryAt, "Waiting for the network: RPC provider is rate limiting", buys[0]!.batchId);
    expect((await progress())?.wait).toMatchObject({ reason: "rate_limit", until: new Date(retryAt).toISOString() });
    app.store.db.prepare("UPDATE executions SET next_attempt_at = 0, error = NULL WHERE batch_id = ?").run(buys[0]!.batchId);

    for (const b of buys) await app.executor.drive(b.id);
    expect(await progress()).toMatchObject({ bought: 2, left: 0, finishedAt: null, wait: { reason: "delivering" } });

    for (const f of app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items) await app.executor.drive(f.id);
    const done = await progress();
    expect(done).toMatchObject({ bought: 2, left: 0, wait: null });
    expect(done?.finishedAt).not.toBeNull();
  });

  it("a thin token's buy cut to its depth: the finished batch waits for the next slice of that token only", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    for (const b of buys) await app.executor.drive(b.id);
    const cut = app.store.getExecution(buys.find((b) => b.assetOut === mBTC)!.id)!;
    const progress = async () => {
      const item = (await feed()).items.find((i) => i.kind === "batch");
      return item?.kind === "batch" ? item.batch.progress : undefined;
    };
    // The pause alone (another batch's slice) is not this batch's.
    markSliceBought(app.store, s.id, "mock", mBTC, Date.parse(cut.updatedAt));
    expect((await progress())?.wait).toBeNull();

    app.store.addCredit({
      strategyId: s.id,
      walletId: w.id,
      depositId: null,
      sourceExecutionId: cut.id,
      asset: mUSD,
      amount: "1",
      note: "Returned: left over after a smaller buy",
    });
    expect((await progress())?.wait).toEqual({
      reason: "liquidity_slice",
      token: mBTC,
      until: new Date(Date.parse(cut.updatedAt) + LIQUIDITY_PACE_MS).toISOString(),
    });
  });

  it("a slice in the engine's own order: the pause is marked before signing, the money comes back on confirmation", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    const cutId = buys.find((b) => b.assetOut === mBTC)!.id;
    // executor.ts marks the pause after the quote's checks, before the signature: before the buy's last update.
    markSliceBought(app.store, s.id, "mock", mBTC);
    const marked = Date.now();
    for (const b of buys) await app.executor.drive(b.id);
    app.store.addCredit({
      strategyId: s.id,
      walletId: w.id,
      depositId: null,
      sourceExecutionId: cutId,
      asset: mUSD,
      amount: "1",
      note: "Returned: left over after a smaller buy",
    });
    const item = (await feed()).items.find((i) => i.kind === "batch");
    const wait = item?.kind === "batch" ? item.batch.progress?.wait : undefined;
    expect(wait).toMatchObject({ reason: "liquidity_slice", token: mBTC });
    expect(Date.parse(wait!.until!)).toBeGreaterThanOrEqual(marked - 1000 + LIQUIDITY_PACE_MS - 1000);
  });

  it("a due buy waits for its wallet while another batch's transaction may be on the chain", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    app.store.db.prepare("UPDATE executions SET batch_id = NULL, status = 'submitted' WHERE id = ?").run(buys[0]!.id);
    const item = (await feed()).items.find((i) => i.kind === "batch");
    expect(item?.kind === "batch" && item.batch.progress?.wait?.reason).toBe("wallet_busy");
  });

  it("filters by type, chain and strategy, and pages", async () => {
    const w = await setupWallet();
    await addDestination();
    const a = await strategy(w.id, { destination: { mode: "forward", address: COLD } });
    const { buys } = await deposit(w.id, mUSD, usd(100));
    for (const b of buys) await app.executor.drive(b.id);
    for (const f of app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items) await app.executor.drive(f.id);
    app.store.updateExecution(buys[0]!.id, { status: "failed", error: "boom" });

    expect((await feed("?type=forward")).items.map((i) => i.kind === "execution" && i.execution.kind)).toEqual(["forward", "forward"]);
    expect((await feed("?type=withdraw")).items).toHaveLength(0);
    const deposits = await feed("?type=deposit");
    expect(deposits.items.every((i) => i.kind === "deposit")).toBe(true);
    expect(deposits.total).toBe(2); // the gas deposit and the simulated one, each on its own
    expect((await feed("?type=buy")).items.map((i) => i.kind)).toEqual(["batch"]);
    expect((await feed("?type=failed")).items.map((i) => i.kind)).toEqual(["batch"]);
    expect((await feed("?type=failed")).items[0]).toMatchObject({ batch: { health: "partial", error: "boom" } });
    expect((await feed("?chain=mock&type=buy")).total).toBe(1);
    expect((await feed("?chain=ethereum")).total).toBe(0);
    expect((await feed(`?strategyId=${a.id}`)).items.map((i) => i.kind)).toEqual(["batch"]);
    expect((await feed("?strategyId=other")).total).toBe(0);

    const page1 = await feed("?limit=1&offset=0");
    const page2 = await feed("?limit=1&offset=1");
    expect(page1.total).toBe(2);
    expect(page1.items).toHaveLength(1);
    expect(page2.items).toHaveLength(1);
    expect(page1.items[0]).not.toEqual(page2.items[0]);
  });

  it("a batch's error in the feed is redacted like the buy's own", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const { buys } = await deposit(w.id, mUSD, usd(100));
    app.store.updateExecution(buys[0]!.id, { status: "failed", error: "fetch failed at https://rpc.example/v2/SECRETPATH?api-key=SECRETQ" });
    const item = (await feed("?type=failed")).items[0];
    expect(item).toMatchObject({ batch: { error: "fetch failed at rpc.example" } });
  });

  it("lists a deposit that is still waiting in the pot on its own", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { schedule: { mode: "threshold", minBatchUsd: 25 } });
    await deposit(w.id, mUSD, usd(10));
    const waiting = await feed(`?strategyId=${s.id}`);
    expect(waiting.items.map((i) => i.kind)).toEqual(["deposit"]);
    await deposit(w.id, mUSD, usd(20));
    expect((await feed(`?strategyId=${s.id}`)).items.map((i) => i.kind)).toEqual(["batch"]);
  });
});

describe("batchFees", () => {
  const e = (kind: Execution["kind"], status: Execution["status"], feeUsd: number | null, usdValue: number | null) => ({ kind, status, feeUsd, usdValue });

  it("counts what a refill and a failed try cost, and only what was bought", () => {
    const all = [
      e("gas_topup", "confirmed", 0.02, 5),
      e("auto_buy", "confirmed", 0.03, 10),
      e("auto_buy", "failed", 0.01, 10),
      e("auto_buy", "skipped", null, 10),
    ];
    expect(batchFees(all, [{ feeUsd: 0.04 }, { feeUsd: null }])).toEqual({ paidUsd: expect.closeTo(0.1, 9), boughtUsd: 10, pct: expect.closeTo(1, 9) });
  });
  it("says nothing before a buy confirmed, nor when a confirmed one has no known fee (paper)", () => {
    expect(batchFees([e("auto_buy", "submitted", null, 10)], [])).toBeNull();
    expect(batchFees([e("auto_buy", "confirmed", 0.03, 10), e("auto_buy", "confirmed", null, 10)], [])).toBeNull();
  });
  it("says nothing while any row paid a fee whose value isn't known: a refused buy's approval, a refill, a forward", () => {
    const paid = { ...e("auto_buy", "skipped", null, 10), feeNative: "63000000000000" };
    const bought = e("auto_buy", "confirmed", 0.03, 10);
    expect(batchFees([bought, paid], [])).toBeNull();
    expect(batchFees([bought, { ...paid, kind: "gas_topup" }], [])).toBeNull();
    expect(batchFees([bought], [{ feeUsd: null, feeNative: "5000" }])).toBeNull();
    expect(batchFees([bought, { ...paid, feeUsd: 0.01 }, { ...paid, feeNative: "0" }], [{ feeUsd: null, feeNative: null }])?.paidUsd).toBeCloseTo(0.04, 9);
  });
});

describe("legDelivery before a buy is quoted", () => {
  const WALLET = "0x00000000000000000000000000000000000000aa";
  const leg = (over: Partial<Parameters<typeof legDelivery>[0]> = {}): Parameters<typeof legDelivery>[0] => ({
    kind: "auto_buy",
    status: "pending",
    chain: "mock",
    toAddress: COLD,
    error: null,
    delivery: null,
    outMeasured: null,
    deliveryPolicy: "direct_or_defer",
    ...over,
  });
  const names = (over: Partial<Parameters<typeof legDelivery>[2]> = {}): Parameters<typeof legDelivery>[2] => ({
    destination: "Cold",
    walletLabel: "Deposits",
    walletAddress: WALLET,
    ...over,
  });

  it("shows the plan the engine would choose: direct for another recipient under a direct policy", () => {
    expect(legDelivery(leg(), null, names())).toMatchObject({ mode: "direct", state: "waiting", address: COLD });
    expect(legDelivery(leg({ deliveryPolicy: "direct_or_forward" }), null, names())).toMatchObject({ mode: "direct", state: "waiting" });
    expect(legDelivery(leg({ deliveryPolicy: "forward" }), null, names())).toMatchObject({ mode: "forward", state: "waiting" });
  });

  it("does not call it direct when the recipient is the wallet itself (any case) or the wallet is a contract vault", () => {
    expect(legDelivery(leg({ toAddress: WALLET.toUpperCase().replace("0X", "0x") }), null, names())).toMatchObject({
      mode: "hold",
      state: "waiting",
      address: WALLET,
    });
    expect(legDelivery(leg(), null, names({ walletIsVault: true }))).toMatchObject({ mode: "forward", state: "waiting", address: COLD });
  });

  it("shows a buy put back in the pot as not sent, with the reason: it bought nothing, so nothing waits to be delivered", () => {
    const why =
      "Deferred: direct delivery to 0x1111…1111 isn't available on this route (uniswap-v3 can't prove the recipient receives the full amount) and this strategy doesn't allow buying first and sending on; returned to the pot";
    expect(legDelivery(leg({ delivery: null, status: "skipped", error: why }), null, names())).toMatchObject({
      mode: "direct",
      state: "cancelled",
      reason: why,
    });
    // anything else that stopped a buy is still a cancelled delivery
    expect(legDelivery(leg({ status: "skipped", error: "Not bought: the recipient is no longer in the address book" }), null, names())).toMatchObject({
      mode: "direct",
      state: "cancelled",
    });
  });

  it("trusts the mode that was stored with the buy once there is one", () => {
    expect(legDelivery(leg({ delivery: "direct", status: "confirmed", outMeasured: true }), null, names({ walletIsVault: true }))).toMatchObject({
      mode: "direct",
      state: "delivered",
    });
    expect(legDelivery(leg({ delivery: "none", status: "confirmed" }), null, names())).toMatchObject({ mode: "hold", state: "kept" });
  });
});
