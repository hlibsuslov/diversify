import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASH, NATIVE, type Analytics, type BasketChange, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/**
 * Editing the basket of a strategy that is already running: what the statistics keep, what happens to buys that are
 * planned but not signed, and the history of the edits.
 */

const E18 = 10n ** 18n;
const usd = (n: number) => BigInt(n) * 10n ** 6n;
const [mUSD, mBTC, mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
const PASSWORD = "correct horse battery staple";

type Item = { token: string; weightBps: number };
type StrategyPerformance = Analytics["strategies"][number];
let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(label = "Deposits"): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status).toBe(200);
  // Gas money arrives before any strategy exists, so it triggers nothing.
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function newBasket(items: Item[], name = "Basket"): Promise<string> {
  const res = await call<{ id: string }>("POST", "/api/baskets", { name, chain: "mock", items });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.id;
}

/** A running strategy over a new basket that spends each deposit in full, split by weights (or by drift when asked). */
async function strategyOn(walletId: string, items: Item[], patch: Record<string, unknown> = {}): Promise<{ strategy: Strategy; basketId: string }> {
  const basketId = await newBasket(items);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId },
    rebalance: "weights",
    maxAssetsPerBuy: 5,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { strategy: res.body, basketId };
}

async function editBasket(id: string, items: Item[], patch: Record<string, unknown> = {}) {
  const current = app.store.getBasket(id)!;
  return call<{ id: string }>("PUT", `/api/baskets/${id}`, {
    name: current.name,
    chain: current.chain,
    description: current.description,
    sector: current.sector,
    items,
    ...patch,
  });
}

/** Simulates a deposit and lets the scheduler spend the pot; returns the new executions, oldest first. */
async function deposit(walletId: string, asset: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  expect((await call("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() })).status).toBe(200);
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
}

async function settle(legs: Execution[]): Promise<void> {
  for (const l of legs) expect((await app.executor.drive(l.id)).status).toBe("confirmed");
}

async function performance(strategyId: string): Promise<StrategyPerformance> {
  const res = await call<Analytics>("GET", "/api/analytics?range=all&includePaper=true");
  expect(res.status).toBe(200);
  return res.body.strategies.find((s) => s.strategyId === strategyId)!;
}

const holding = (p: StrategyPerformance, token: string) => p.holdings.find((h) => h.token === token);
const credits = (strategyId: string) =>
  app.store.db.prepare("SELECT * FROM credits WHERE strategy_id = ?").all(strategyId) as {
    id: string;
    amount: string;
    asset: string;
    reserved_for: string | null;
    batch_id: string | null;
    source_execution_id: string | null;
  }[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-basket-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a token removed from the basket", () => {
  it("keeps its holding, cost and profit in the statistics, marked as removed, with a target of 0%", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    await settle(await deposit(w.id, mUSD, usd(100)));
    const before = await performance(strategy.id);
    expect(holding(before, mETH)).toMatchObject({ inBasket: true, targetWeightBps: 5000 });

    expect((await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }])).status).toBe(200);

    const after = await performance(strategy.id);
    const eth = holding(after, mETH)!;
    expect(eth).toMatchObject({ inBasket: false, targetWeightBps: 0, symbol: "mETH" });
    expect(BigInt(eth.acquired)).toBeGreaterThan(0n);
    expect(eth.investedUsd).toBeCloseTo(50, 1);
    expect(eth.valueUsd).not.toBeNull();
    expect(eth.weightBps).toBeGreaterThan(4000);
    expect(holding(after, mBTC)).toMatchObject({ inBasket: true, targetWeightBps: 10_000 });
    // Nothing disappeared from the totals.
    expect(after.investedUsd).toBeCloseTo(before.investedUsd, 6);
    expect(after.currentValueUsd).toBeCloseTo(before.currentValueUsd!, 6);
    expect(after.pnlUsd).toBeCloseTo(before.pnlUsd!, 6);
  });

  it("continues the same position when it is added back: one row, one cost basis, drift counts what is already held", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(
      w.id,
      [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
      { rebalance: "drift" },
    );
    await settle(await deposit(w.id, mUSD, usd(100))); // $50 each
    const firstEth = BigInt(holding(await performance(strategy.id), mETH)!.acquired);

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);
    const [onlyBtc] = await deposit(w.id, mUSD, usd(100));
    expect(onlyBtc!.assetOut).toBe(mBTC);
    await settle([onlyBtc!]);

    await editBasket(basketId, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    const [back] = await deposit(w.id, mUSD, usd(50));
    // $150 of BTC against $50 of ETH: the underweight ETH gets the whole batch, and its weight counts the earlier position.
    expect(back!.assetOut).toBe(mETH);
    expect(BigInt(back!.amountIn)).toBe(usd(50));
    const share = Number(app.store.getExecution(back!.id)!.params.currentWeightBps);
    expect(share).toBeGreaterThan(2000);
    expect(share).toBeLessThan(3000);
    await settle([back!]);

    const p = await performance(strategy.id);
    expect(p.holdings.filter((h) => h.token === mETH)).toHaveLength(1);
    const eth = holding(p, mETH)!;
    expect(eth.inBasket).toBe(true);
    expect(BigInt(eth.acquired)).toBeGreaterThan(firstEth);
    expect(eth.investedUsd).toBeCloseTo(100, 1);
    expect(app.store.acquiredByToken(strategy.id).get(mETH)!.investedUsd).toBeCloseTo(100, 1);
  });

  it("is the same token whatever the case of its address or the symbol the catalog shows", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    await settle(await deposit(w.id, mUSD, usd(100)));

    // The same address written in capitals is no change at all.
    const before = app.store.basketChanges([basketId], "mock", 10).length;
    await editBasket(basketId, [
      { token: mBTC, weightBps: 5000 },
      { token: `0x${mETH.slice(2).toUpperCase()}`, weightBps: 5000 },
    ]);
    expect(app.store.getBasket(basketId)!.items.map((i) => i.token)).toEqual([mBTC, mETH]);
    expect(app.store.basketChanges([basketId], "mock", 10)).toHaveLength(before);

    // A basket saved long ago with a checksummed address still lines up with the trades.
    app.store.db.prepare("UPDATE baskets SET config = ? WHERE id = ?").run(
      JSON.stringify({
        description: "",
        sector: "",
        items: [
          { token: mBTC, weightBps: 5000 },
          { token: `0x${mETH.slice(2).toUpperCase()}`, weightBps: 5000 },
        ],
      }),
      basketId,
    );
    // The catalog renames the token.
    app.store.db.prepare("UPDATE tokens SET symbol = 'mETH2', name = 'Renamed' WHERE chain = 'mock' AND address = ?").run(mETH);

    const p = await performance(strategy.id);
    const rows = p.holdings.filter((h) => h.token === mETH);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ symbol: "mETH2", inBasket: true, targetWeightBps: 5000 });
    expect(rows[0]!.investedUsd).toBeCloseTo(50, 1);
  });

  it("is shown against target 0% in every rotation slot except the active one, and is not 'removed' while another basket lists it", async () => {
    const w = await setupWallet();
    const a = await newBasket([{ token: mBTC, weightBps: 10_000 }], "A");
    const b = await newBasket([{ token: mETH, weightBps: 10_000 }], "B");
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "Rotation",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      rebalance: "weights",
      maxAssetsPerBuy: 5,
      allocation: { mode: "rotation", period: "week", basketIds: [a, b], anchor: new Date().toISOString() },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await settle(await deposit(w.id, mUSD, usd(100))); // slot 0: basket A

    // Basket A drops BTC for DOGE; BTC is listed nowhere any more.
    await editBasket(a, [{ token: mDOGE, weightBps: 10_000 }]);
    const p = await performance(res.body.id);
    expect(holding(p, mBTC)).toMatchObject({ inBasket: false, targetWeightBps: 0 });
    expect(holding(p, mDOGE)).toMatchObject({ inBasket: true, targetWeightBps: 10_000 });
    // Basket B is not active, but still lists ETH: a token of another slot is not "removed".
    await editBasket(b, [
      { token: mETH, weightBps: 9_999 },
      { token: mBTC, weightBps: 1 },
    ]);
    expect(holding(await performance(res.body.id), mBTC)).toMatchObject({ inBasket: true, targetWeightBps: 0 });
  });
});

describe("a weight change in the middle of a batch", () => {
  it("retires the unsigned buys planned with the old weights; the pot is split by the new ones (replan.ts)", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const first = await deposit(w.id, mUSD, usd(100));
    expect(Object.fromEntries(first.map((l) => [l.assetOut, l.amountIn]))).toEqual({ [mBTC]: usd(60).toString(), [mETH]: usd(40).toString() });

    expect(
      (
        await editBasket(basketId, [
          { token: mBTC, weightBps: 2000 },
          { token: mETH, weightBps: 8000 },
        ])
      ).status,
    ).toBe(200);

    for (const l of first) expect(app.store.getExecution(l.id)).toMatchObject({ status: "cancelled", error: expect.stringMatching(/superseded/) });
    expect(
      app.store
        .getBatch(first[0]!.batchId!)!
        .plan.legs!.map((l) => [l.token, l.targetWeightBps])
        .sort(),
    ).toEqual(
      [
        [mBTC, 6000],
        [mETH, 4000],
      ].sort(),
    );
    // Their money is back in the pot, free (not kept for the old legs' tokens), and the next batch spends it by the new weights.
    const returned = credits(strategy.id).filter((c) => c.source_execution_id);
    expect(returned.map((c) => [c.amount, c.reserved_for])).toEqual(
      expect.arrayContaining([
        [usd(60).toString(), null],
        [usd(40).toString(), null],
      ]),
    );
    const next = await deposit(w.id, mUSD, usd(100));
    expect(Object.fromEntries(next.map((l) => [l.assetOut, l.amountIn]))).toEqual({ [mBTC]: usd(40).toString(), [mETH]: usd(160).toString() });
  });
});

describe("a batch that is being planned while the basket is edited", () => {
  it("starts over with the new basket instead of buying a token that was just removed", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    expect((await call("POST", "/api/deposits/simulate", { walletId: w.id, asset: mUSD, amount: usd(100).toString() })).status).toBe(200);
    // The edit lands while the scheduler waits for the network fee estimate.
    const estimate = app.chains.mock.estimateSwapFee.bind(app.chains.mock);
    let edited = false;
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(async (level) => {
      if (!edited) {
        edited = true;
        expect((await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }])).status).toBe(200);
      }
      return estimate(level);
    });

    await app.scheduler.tick();
    expect(app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).total).toBe(0);
    expect(app.store.openCredits(strategy.id)).toHaveLength(1);

    await app.scheduler.tick();
    const buys = app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).items;
    expect(buys.map((e) => [e.assetOut, e.amountIn])).toEqual([[mBTC, usd(100).toString()]]);
  });
});

describe("a buy that is planned but not signed for a token that leaves the basket", () => {
  const ids = (legs: Execution[], token: string) => legs.find((l) => l.assetOut === token)!.id;

  it("is cancelled and its money goes back to the pot exactly once, then buys the current basket", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const legs = await deposit(w.id, mUSD, usd(100));
    const eth = ids(legs, mETH);
    const btc = ids(legs, mBTC);

    expect((await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }])).status).toBe(200);

    expect(app.store.getExecution(eth)).toMatchObject({ status: "cancelled" });
    expect(app.store.getExecution(eth)!.error).toMatch(/removed from the basket/);
    // The BTC buy was planned with the old weights too: retired, its money back for the current plan.
    expect(app.store.getExecution(btc)).toMatchObject({ status: "cancelled", error: expect.stringMatching(/superseded/) });
    const returned = credits(strategy.id).filter((c) => c.source_execution_id === eth);
    expect(returned).toHaveLength(1);
    expect(returned[0]).toMatchObject({ amount: usd(40).toString(), asset: mUSD });

    // The same edit again, an operator's cancel, and the engine trying the leg: nothing is returned a second time.
    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);
    expect((await call("POST", `/api/executions/${eth}/cancel`)).status).toBe(409);
    expect((await app.executor.drive(eth)).status).toBe("cancelled");
    expect(credits(strategy.id).filter((c) => c.source_execution_id === eth)).toHaveLength(1);

    // The next batch spends it on what the basket lists now. Every unit is in exactly one place.
    await app.scheduler.tick();
    const buys = app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).items.filter((e) => e.kind === "auto_buy");
    const live = buys.filter((e) => e.status !== "cancelled");
    expect(live.map((e) => e.assetOut)).toEqual([mBTC]);
    expect(live.reduce((sum, e) => sum + BigInt(e.amountIn), 0n)).toBe(usd(100));
    expect(app.store.openCredits(strategy.id)).toHaveLength(0);
  });

  it("is not returned twice when the engine already gave the money back by itself", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const legs = await deposit(w.id, mUSD, usd(100));
    const eth = app.store.getExecution(ids(legs, mETH))!;
    // What Executor.deferToPot does the moment before it throws.
    app.store.addCredit({
      strategyId: strategy.id,
      walletId: w.id,
      depositId: null,
      sourceExecutionId: eth.id,
      asset: eth.assetIn,
      amount: eth.amountIn,
      note: "Returned: fee too high",
    });

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);

    expect(app.store.getExecution(eth.id)!.status).toBe("cancelled");
    expect(credits(strategy.id).filter((c) => c.source_execution_id === eth.id)).toHaveLength(1);
  });

  it("leaves a buy that is already being signed or sent to finish", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const legs = await deposit(w.id, mUSD, usd(100));
    const eth = ids(legs, mETH);
    app.store.updateExecution(eth, { status: "simulated" });

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);

    expect(app.store.getExecution(eth)!.status).toBe("simulated");
    // Only the unsigned BTC buy was retired; nothing of the ETH buy being signed is returned.
    expect(credits(strategy.id).filter((c) => c.source_execution_id === eth)).toHaveLength(0);
    for (const status of ["signed", "submitted"] as const) {
      app.store.updateExecution(eth, { status });
      await editBasket(basketId, [
        { token: mBTC, weightBps: 9_000 },
        { token: mETH, weightBps: 1_000 },
      ]);
      await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);
      expect(app.store.getExecution(eth)!.status).toBe(status);
    }
    expect(credits(strategy.id).filter((c) => c.source_execution_id === eth)).toHaveLength(0);
  });

  it("an edit of one basket of a rotation retires that strategy's unsigned buys, never another strategy's", async () => {
    const w = await setupWallet();
    const a = await newBasket(
      [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
      "A",
    );
    const b = await newBasket([{ token: mETH, weightBps: 10_000 }], "B");
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "Rotation",
      enabled: true,
      walletId: w.id,
      percentBps: 5000,
      rebalance: "weights",
      maxAssetsPerBuy: 5,
      allocation: { mode: "rotation", period: "week", basketIds: [a, b], anchor: new Date().toISOString() },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const other = await call<Strategy>("POST", "/api/strategies", {
      name: "Other",
      enabled: true,
      walletId: w.id,
      percentBps: 5000,
      rebalance: "weights",
      maxAssetsPerBuy: 5,
      allocation: { mode: "basket", basketId: await newBasket([{ token: mDOGE, weightBps: 10_000 }], "C") },
    });
    expect(other.status).toBe(200);
    const legs = await deposit(w.id, mUSD, usd(100));
    const mine = legs.filter((l) => l.strategyId === res.body.id);
    expect(mine.map((l) => l.assetOut).sort()).toEqual([mBTC, mETH].sort());

    // Basket A loses ETH (B still lists it): the plans this strategy made with A as it was are retired, ETH's and BTC's alike.
    await editBasket(a, [{ token: mBTC, weightBps: 10_000 }]);
    const status = (l: Execution) => app.store.getExecution(l.id)!.status;
    expect(mine.map(status)).toEqual(["cancelled", "cancelled"]);
    // The other strategy buys another basket: its buy is untouched.
    expect(legs.filter((l) => l.strategyId === other.body.id).map(status)).toEqual(["pending"]);
    expect(credits(res.body.id).filter((c) => c.source_execution_id)).toHaveLength(2);
    expect(credits(other.body.id).filter((c) => c.source_execution_id)).toHaveLength(0);
  });

  it("returns the stablecoin share's conversion when the share is dropped, and keeps the rest", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 7000 },
      { token: CASH, weightBps: 3000 },
    ]);
    const legs = await deposit(w.id, NATIVE, 1n * E18);
    const cashLeg = legs.find((l) => l.assetOut === mUSD)!;
    expect(app.store.getExecution(cashLeg.id)!.params.cash).toBe(true);

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);
    expect(app.store.getExecution(cashLeg.id)!.status).toBe("cancelled");
    // The BTC buy was planned at 70%: retired too, for the basket as it is now.
    expect(app.store.getExecution(legs.find((l) => l.assetOut === mBTC)!.id)!.status).toBe("cancelled");
    expect(credits(strategy.id).filter((c) => c.source_execution_id === cashLeg.id)).toHaveLength(1);
  });

  it("goes back as simulated money when it was bought with simulated money: never as real money", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const fake = app.store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: strategy.id,
      parentId: null,
      assetIn: mUSD,
      assetOut: mETH,
      amountIn: usd(10).toString(),
      toAddress: null,
      params: { simulated: true },
    })!;

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);

    expect(app.store.getExecution(fake.id)!.status).toBe("cancelled");
    expect(credits(strategy.id)).toMatchObject([{ source_execution_id: fake.id, amount: usd(10).toString(), simulated: 1 }]);
    // It stays test money: a batch of it is simulated, never paid from the wallet's real balance.
    expect(app.store.openCredits(strategy.id).every((c) => c.simulated)).toBe(true);
  });

  it("is also returned when the strategy is switched to another basket", async () => {
    const w = await setupWallet();
    const { strategy } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ]);
    const legs = await deposit(w.id, mUSD, usd(100));
    const next = await newBasket([{ token: mBTC, weightBps: 10_000 }], "Only BTC");

    const { id, state: _state, createdAt: _c, updatedAt: _u, chain: _ch, ...input } = strategy;
    expect((await call("PUT", `/api/strategies/${id}`, { ...input, allocation: { mode: "basket", basketId: next } })).status).toBe(200);

    expect(app.store.getExecution(ids(legs, mETH))!.status).toBe("cancelled");
    // Planned from the old basket, the BTC buy is retired as well: the money is split by the new basket.
    expect(app.store.getExecution(ids(legs, mBTC))!.status).toBe("cancelled");
    expect(credits(id).filter((c) => c.source_execution_id)).toHaveLength(2);
    expect(app.store.openCredits(id).every((c) => c.reservedFor === null)).toBe(true);
    expect(app.store.listEvents({ type: "strategies", limit: 5 }).some((e) => /now buys Only BTC/.test(e.message))).toBe(true);
  });
});

describe("the history of basket edits", () => {
  const changes = async (strategyId: string) => (await call<BasketChange[]>("GET", `/api/strategies/${strategyId}/basket-changes`)).body;

  it("records each edit of tokens or weights, newest first, and logs an event", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    expect(await changes(strategy.id)).toEqual([]);

    await editBasket(basketId, [
      { token: mBTC, weightBps: 7000 },
      { token: mETH, weightBps: 3000 },
    ]);
    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);

    const list = await changes(strategy.id);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      basketId,
      basketName: "Basket",
      before: [
        { token: mBTC, weightBps: 7000 },
        { token: mETH, weightBps: 3000 },
      ],
      after: [{ token: mBTC, weightBps: 10_000 }],
    });
    expect(list[1]).toMatchObject({
      before: [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
      after: [
        { token: mBTC, weightBps: 7000 },
        { token: mETH, weightBps: 3000 },
      ],
    });
    expect(Date.parse(list[0]!.at)).toBeGreaterThanOrEqual(Date.parse(list[1]!.at));

    const events = app.store.listEvents({ type: "baskets", limit: 10 }).filter((e) => /changed/.test(e.message));
    expect(events).toHaveLength(2);
    expect(events[0]!.message).toMatch(/removed mETH/);
    expect(events[1]!.message).toMatch(/weights mBTC 50% → 70%/);
    expect(events[0]!.data).toMatchObject({ basketId, strategyIds: [strategy.id] });
  });

  it("is not written for a rename, a new description or the same items in another order", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    await editBasket(
      basketId,
      [
        { token: mETH, weightBps: 5000 },
        { token: mBTC, weightBps: 5000 },
      ],
      { name: "Renamed", description: "now with words" },
    );
    expect(await changes(strategy.id)).toEqual([]);
    expect(app.store.listEvents({ type: "baskets", limit: 10 }).filter((e) => /changed/.test(e.message))).toHaveLength(0);
  });

  it("belongs to the strategies that use the basket, across a rotation, and stays when the basket is deleted", async () => {
    const w = await setupWallet();
    const a = await newBasket([{ token: mBTC, weightBps: 10_000 }], "A");
    const b = await newBasket([{ token: mETH, weightBps: 10_000 }], "B");
    const spare = await newBasket([{ token: mDOGE, weightBps: 10_000 }], "Spare");
    const rotation = await call<Strategy>("POST", "/api/strategies", {
      name: "Rotation",
      enabled: false,
      walletId: w.id,
      percentBps: 5000,
      allocation: { mode: "rotation", period: "week", basketIds: [a, b], anchor: new Date().toISOString() },
    });
    expect(rotation.status).toBe(200);
    await editBasket(a, [
      { token: mBTC, weightBps: 9000 },
      { token: mDOGE, weightBps: 1000 },
    ]);
    await editBasket(b, [
      { token: mETH, weightBps: 9000 },
      { token: mDOGE, weightBps: 1000 },
    ]);
    await editBasket(spare, [{ token: mBTC, weightBps: 10_000 }]);

    expect((await changes(rotation.body.id)).map((c) => c.basketName)).toEqual(["B", "A"]);
    expect(app.store.basketChanges([spare], "mock", 10)).toHaveLength(1);
    expect((await call("DELETE", `/api/baskets/${spare}`)).status).toBe(200);
    expect(app.store.basketChanges([spare], "mock", 10)).toHaveLength(1);
  });
});

describe("edits that would break a strategy's statistics", () => {
  it("do not move a strategy that has history to another address, and say why", async () => {
    const w = await setupWallet();
    const other = await setupWallet("Second");
    const { strategy } = await strategyOn(w.id, [{ token: mBTC, weightBps: 10_000 }]);
    const { id, state: _state, createdAt: _c, updatedAt: _u, chain: _ch, ...input } = strategy;

    // A brand-new strategy has nothing to lose: its address may still change.
    expect((await call("PUT", `/api/strategies/${id}`, { ...input, walletId: other.id })).status).toBe(200);
    expect((await call("PUT", `/api/strategies/${id}`, { ...input, walletId: w.id })).status).toBe(200);

    await settle(await deposit(w.id, mUSD, usd(10)));
    const res = await call<{ error: string; message: string }>("PUT", `/api/strategies/${id}`, { ...input, walletId: other.id });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("wallet_locked");
    expect(res.body.message).toMatch(/can't move to another/);
    expect(app.store.getStrategy(id)!.walletId).toBe(w.id);
    // Everything else about it stays editable.
    expect((await call("PUT", `/api/strategies/${id}`, { ...input, walletId: w.id, percentBps: 5000 })).status).toBe(200);
  });

  it("do not change the network of a basket a strategy uses", async () => {
    const w = await setupWallet();
    const { basketId } = await strategyOn(w.id, [{ token: mBTC, weightBps: 10_000 }]);
    const res = await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }], { chain: "ethereum" });
    expect(res.status).toBe(409);
    expect(app.store.getBasket(basketId)!.chain).toBe("mock");
  });
});

describe("the stablecoin share in the statistics", () => {
  it("counts once, and stays visible after the share is taken out of the basket", async () => {
    const w = await setupWallet();
    const { strategy, basketId } = await strategyOn(w.id, [
      { token: mBTC, weightBps: 7000 },
      { token: CASH, weightBps: 3000 },
    ]);
    await settle(await deposit(w.id, mUSD, usd(100))); // $70 of BTC, $30 stays as mUSD
    await settle((await deposit(w.id, NATIVE, 1n * E18)).filter((l) => l.kind === "auto_buy")); // $600: BTC and a converted stablecoin share

    const before = await performance(strategy.id);
    const cash = holding(before, CASH)!;
    expect(cash).toMatchObject({ inBasket: true, targetWeightBps: 3000 });
    expect(cash.valueUsd).toBeGreaterThan(200);
    // The converted share is part of the cash bucket, not a second mUSD row.
    expect(holding(before, mUSD)).toBeUndefined();
    // Profit is only price movement and swap costs: it must not grow by the dollars that merely stayed as stablecoins.
    expect(Math.abs(before.pnlUsd!)).toBeLessThan(before.investedUsd * 0.02);

    await editBasket(basketId, [{ token: mBTC, weightBps: 10_000 }]);
    const after = await performance(strategy.id);
    expect(holding(after, CASH)).toMatchObject({ inBasket: false, targetWeightBps: 0, valueUsd: cash.valueUsd });
    expect(after.currentValueUsd).toBeCloseTo(before.currentValueUsd!, 6);
    expect(after.pnlUsd).toBeCloseTo(before.pnlUsd!, 6);
  });
});
