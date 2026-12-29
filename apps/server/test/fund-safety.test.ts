import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASH, CHAINS, formatUnits, NATIVE, type Execution, type StrategyFundResult, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { closeDb, openDb, type Db } from "../src/db/db.ts";
import { publicExecution, Store } from "../src/db/store.ts";
import { Executor } from "../src/engine/executor.ts";

// Regression tests for the fund-safety audit: each one fails against the engine before its fix.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(n) * 10n ** 6n;
const weekly = { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } };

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

async function strategy(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const { targetToken, items, ...rest } = patch as { targetToken?: string; items?: { token: string; weightBps: number }[] };
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Test basket",
    chain: "mock",
    items: items ?? [{ token: targetToken ?? mBTC, weightBps: 10_000 }],
  });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "BTC stack",
    enabled: true,
    walletId,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    ...rest,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Simulates a deposit, lets the scheduler spend pots, returns the executions that appeared. */
async function deposit(walletId: string, asset: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  const res = await call("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-fund-safety-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("a transaction that looks expired (EVM false-expiry double buy)", () => {
  /** `label`: which transaction is in flight, the swap of a coin or the approval before the swap of a token. */
  async function submitted(label: "swap" | "approve" = "swap") {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, label === "swap" ? NATIVE : mUSD, label === "swap" ? 2n * E18 : 100_000_000n);
    await app.executor.drive(e!.id, 1);
    const row = app.store.getExecution(e!.id)!;
    expect(row.status).toBe("submitted");
    expect(row.txs.map((t) => t.label)).toEqual([label]);
    return { w, id: e!.id, first: row.txs[0]!.signed };
  }
  /** The nodes answer "expired" for these hashes; everything else is asked of the simulator chain. */
  function expiring(hashes: Set<string>) {
    const mock = app.chains.mock;
    const real = mock.getTxStatus.bind(mock);
    return vi.spyOn(mock, "getTxStatus").mockImplementation(async (signed, watch) => (hashes.has(signed.hash) ? { state: "expired" } : real(signed, watch)));
  }
  /** The chain proves that none of them landed. */
  const proven = () => vi.spyOn(app.chains.mock, "provesNeverLanded").mockResolvedValue(true);
  /** Signs like the EVM driver: with the nonce it is told to use (the simulator numbers its own). */
  function honouringNonce() {
    const mock = app.chains.mock;
    const real = mock.sign.bind(mock);
    return vi.spyOn(mock, "sign").mockImplementation(async (tx, key, opts) => {
      const signed = await real(tx, key, opts);
      return opts?.nonce === undefined ? signed : { ...signed, validity: { nonce: opts.nonce } };
    });
  }
  /** Pretends the gap since the last sighting has passed. */
  const later = (id: string) => {
    const e = app.store.getExecution(id)!;
    app.store.updateExecution(id, { txs: e.txs.map((t) => (t.lastExpiredCheckAt ? { ...t, lastExpiredCheckAt: 0 } : t)), nextAttemptAt: 0 });
  };
  /** Three sightings, spaced apart. */
  const giveUp = async (id: string, executor: Executor = app.executor) => {
    for (let i = 0; i < 3; i++) {
      later(id);
      await executor.drive(id, 1);
    }
  };

  it("is given up on only after three consecutive sightings, spaced apart, and a proof", async () => {
    const { id, first } = await submitted();
    expiring(new Set([first.hash]));
    const proof = proven();

    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)).toMatchObject({ status: "submitted" });
    expect(app.store.getExecution(id)!.txs[0]).toMatchObject({ state: "submitted", expiredChecks: 1 });

    await app.executor.drive(id, 1); // right away: too soon after the last sighting to count as another
    expect(app.store.getExecution(id)!.txs[0]!.expiredChecks).toBe(1);

    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)).toMatchObject({ status: "submitted" });
    expect(app.store.getExecution(id)!.txs[0]!.expiredChecks).toBe(2);
    expect(proof).not.toHaveBeenCalled();

    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)).toMatchObject({ status: "pending" });
    expect(app.store.getExecution(id)!.txs[0]!.state).toBe("expired");
  });

  it("starts the count again when a node answers anything but expired", async () => {
    const { id } = await submitted();
    vi.spyOn(app.chains.mock, "getTxStatus")
      .mockResolvedValueOnce({ state: "expired" })
      .mockResolvedValueOnce({ state: "pending" })
      .mockResolvedValueOnce({ state: "expired" });
    await app.executor.drive(id, 1);
    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)!.txs[0]!.expiredChecks).toBeUndefined();
    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)!.txs[0]).toMatchObject({ state: "submitted", expiredChecks: 1 });
  });

  it("keeps counting across a restart", async () => {
    const { id, first } = await submitted();
    expiring(new Set([first.hash]));
    proven();
    await app.executor.drive(id, 1);
    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)!.txs[0]!.expiredChecks).toBe(2);

    // A fresh process over the same database: the two sightings are in the stored tx, the third one finishes the count.
    const restarted = new Executor({
      store: app.store,
      chains: app.chains,
      vault: app.vault,
      bus: app.bus,
      prices: app.prices,
      catalog: app.catalog,
      config: app.config,
    });
    restarted.recover();
    later(id);
    await restarted.drive(id, 1);
    expect(app.store.getExecution(id)).toMatchObject({ status: "pending" });
    expect(app.store.getExecution(id)!.txs[0]!.state).toBe("expired");
  });

  it("a swap without a proof is not replaced; with one its replacement takes a fresh nonce, the old one being used", async () => {
    const { id, first } = await submitted();
    const lagging = expiring(new Set([first.hash]));
    const sign = vi.spyOn(app.chains.mock, "sign");
    await giveUp(id);
    await giveUp(id);
    expect(app.store.getExecution(id)).toMatchObject({ status: "submitted", txs: [{ state: "submitted", expiredChecks: 6 }] });
    expect(sign).not.toHaveBeenCalled();

    proven();
    later(id);
    await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)!.status).toBe("pending");
    await app.executor.drive(id, 1);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0]![2]!.nonce).toBeUndefined();
    lagging.mockRestore();
  });

  it("signs an approval's replacement with the nonce of the tx it replaces, so only one of the two can be mined", async () => {
    const { id, first } = await submitted("approve");
    expiring(new Set([first.hash]));
    const sign = vi.spyOn(app.chains.mock, "sign");
    await giveUp(id);
    expect(app.store.getExecution(id)!.status).toBe("pending");

    await app.executor.drive(id, 1);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0]![2]).toMatchObject({ nonce: first.validity.nonce });
    expect(app.store.getExecution(id)!.txs.map((t) => t.state)).toEqual(["expired", "submitted"]);
  });

  it("a swap whose node catches up after many sightings counts, and nothing else is signed", async () => {
    const { id, first } = await submitted();
    const lagging = expiring(new Set([first.hash]));
    const sign = vi.spyOn(app.chains.mock, "sign");
    await giveUp(id);
    lagging.mockRestore();
    const done = await app.executor.drive(id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(sign).not.toHaveBeenCalled();
    expect(done.txs).toHaveLength(1);
  });

  it("tracks an approval again, instead of replacing it, when it turns up on chain after being given up on", async () => {
    const { id, first } = await submitted("approve");
    const lagging = expiring(new Set([first.hash]));
    const sign = vi.spyOn(app.chains.mock, "sign");
    await giveUp(id);
    expect(app.store.getExecution(id)!.status).toBe("pending");

    lagging.mockRestore(); // the node that had not seen the block catches up
    const done = await app.executor.drive(id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    // Only the swap that follows it is signed.
    expect(sign).toHaveBeenCalledTimes(1);
    expect(done.txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    expect(BigInt(done.actualOut!)).toBeGreaterThan(0n);
  });

  it("uses a fresh nonce for an approval only once the replacement on the same nonce has also been given up on", async () => {
    const { id, first } = await submitted("approve");
    const hashes = new Set([first.hash]);
    expiring(hashes);
    const sign = honouringNonce();
    await giveUp(id);
    await app.executor.drive(id, 1); // replacement, same nonce
    hashes.add(app.store.getExecution(id)!.txs[1]!.signed.hash);
    await giveUp(id);
    await app.executor.drive(id, 1);

    expect(sign).toHaveBeenCalledTimes(2);
    expect(sign.mock.calls[0]![2]).toMatchObject({ nonce: first.validity.nonce });
    expect(sign.mock.calls[1]![2]!.nonce).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("the emergency stop at signing and at broadcast", () => {
  it("is honoured when it goes on while the trade is being simulated: nothing is signed", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const mock = app.chains.mock;
    const real = mock.simulate.bind(mock);
    vi.spyOn(mock, "simulate").mockImplementation(async (tx, wallet) => {
      const r = await real(tx, wallet);
      app.store.updateSettings({ killSwitch: true });
      return r;
    });
    const sign = vi.spyOn(mock, "sign");
    const broadcast = vi.spyOn(mock, "broadcast");
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(app.store.getExecution(e!.id)!.error).toMatch(/Not signed: emergency stop/);
    expect(sign).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();

    vi.mocked(mock.simulate).mockRestore();
    app.store.updateSettings({ killSwitch: false });
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });

  it("stops an approval-then-swap pair between the two transactions", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, mUSD, usd(1_000));
    const mock = app.chains.mock;
    const real = mock.simulate.bind(mock);
    const simulate = vi.spyOn(mock, "simulate").mockImplementation(async (tx, wallet) => {
      const r = await real(tx, wallet);
      if (tx.label === "swap") app.store.updateSettings({ killSwitch: true });
      return r;
    });
    const sign = vi.spyOn(mock, "sign");
    await app.executor.drive(e!.id, 2); // approve is signed and mined; the swap is about to be signed
    const row = app.store.getExecution(e!.id)!;
    expect(row.status).toBe("pending");
    expect(row.error).toMatch(/emergency stop/);
    expect(row.txs.map((t) => [t.label, t.state])).toEqual([["approve", "confirmed"]]);
    expect(sign).toHaveBeenCalledTimes(1);

    simulate.mockRestore();
    app.store.updateSettings({ killSwitch: false });
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
  });

  it("parks a transaction signed just before the stop went on, without broadcasting it", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const mock = app.chains.mock;
    const real = mock.sign.bind(mock);
    const sign = vi.spyOn(mock, "sign").mockImplementation(async (tx, key, opts) => {
      const s = await real(tx, key, opts);
      app.store.updateSettings({ killSwitch: true });
      return s;
    });
    const broadcast = vi.spyOn(mock, "broadcast");
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)).toMatchObject({ status: "signed" });
    expect(app.store.getExecution(e!.id)!.error).toMatch(/Signed, not sent: emergency stop/);
    expect(broadcast).not.toHaveBeenCalled();

    sign.mockRestore();
    app.store.updateSettings({ killSwitch: false });
    app.store.updateExecution(e!.id, { nextAttemptAt: 0 });
    expect((await app.executor.drive(e!.id)).status).toBe("confirmed");
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("cancelling while the engine waits on the network", () => {
  it("is never overwritten, and the cancelled trade is never signed", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const mock = app.chains.mock;
    const real = mock.quote.bind(mock);
    vi.spyOn(mock, "quote").mockImplementation(async (req) => {
      expect((await call("POST", `/api/executions/${e!.id}/cancel`)).status).toBe(200);
      return real(req);
    });
    const sign = vi.spyOn(mock, "sign");
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)).toMatchObject({ status: "cancelled", error: "Cancelled by operator" });
    expect(sign).not.toHaveBeenCalled();
    expect(await mock.getBalance(w.address, mBTC)).toBe(0n);
  });

  it("stays cancelled even when the step then fails", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async () => {
      expect((await call("POST", `/api/executions/${e!.id}/cancel`)).status).toBe(200);
      throw new Error("rpc went away");
    });
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)!.status).toBe("cancelled");
  });

  it("moves an execution only from the state it was read in", async () => {
    const w = await setupWallet();
    const row = app.store.insertExecution({
      kind: "withdraw",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: null,
      amountIn: "1",
      toAddress: null,
    })!;
    expect(app.store.transitionExecution(row.id, ["quoted", "simulated"], { status: "confirmed" })).toBeNull();
    expect(app.store.getExecution(row.id)!.status).toBe("pending");
    expect(app.store.transitionExecution(row.id, ["pending"], { status: "cancelled" })?.status).toBe("cancelled");
    expect(app.store.transitionExecution(row.id, ["pending"], { status: "quoted" })).toBeNull();
    expect(app.store.getExecution(row.id)!.status).toBe("cancelled");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("retrying a deferred buy", () => {
  it("is refused once its money went back to the pot, and allowed for a plain skip", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { percentBps: 10_000, maxPriceImpactBps: 100 });
    const [e] = await deposit(w.id, mUSD, usd(200_000)); // ~9% of the pool: deferred
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(app.store.hasReturnedCredit(e!.id)).toBe(true);

    const retry = await call<{ error?: string }>("POST", `/api/executions/${e!.id}/retry`);
    expect(retry.status).toBe(409);
    expect(app.store.getExecution(e!.id)!.status).toBe("skipped");
    // The pot still holds the money exactly once.
    const state = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state;
    expect(state.potUsd).toBeCloseTo(200_000, 0);
  });

  it("a plain skip of a batch buy gives its money back too, once, and pauses the strategy instead of planning it again at once", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { percentBps: 10_000, triggerAssets: [NATIVE] });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    // Raised after the batch was planned: the planner leaves out what is under the reserve (swap-retry.test.ts), the executor checks again.
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (5n * E18).toString() } });
    expect((await app.executor.drive(e!.id)).status).toBe("skipped"); // balance within the gas reserve
    expect(app.store.returnedCredit(e!.id)).toMatchObject({ asset: NATIVE, amount: e!.amountIn });
    expect((await call("POST", `/api/executions/${e!.id}/retry`)).status).toBe(409);
    expect(app.store.getKv<{ until: number }>(`cooldown:${s.id}`)!.until).toBeGreaterThan(Date.now());
  });

  it("still retries a skipped manual buy: it never took money from a pot", async () => {
    const w = await setupWallet();
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (5n * E18).toString() } });
    const e = app.store.insertExecution({
      kind: "manual_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      toAddress: null,
    })!;
    expect((await app.executor.drive(e.id)).status).toBe("skipped"); // balance within the gas reserve
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    const retry = await call<Execution>("POST", `/api/executions/${e.id}/retry`);
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe("pending");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("the global daily cap with buys running in parallel", () => {
  it("is not exceeded when two wallets size their buys at the same moment", async () => {
    app.store.updateSettings({ globalDailyCapUsd: 800 });
    const a = await setupWallet("A");
    const b = await setupWallet("B");
    await strategy(a.id, { percentBps: 10_000 });
    await strategy(b.id, { percentBps: 10_000 });
    const [ea] = await deposit(a.id, NATIVE, 1n * E18); // $600 each
    const [eb] = await deposit(b.id, NATIVE, 1n * E18);
    expect(ea?.status).toBe("pending");
    expect(eb?.status).toBe("pending");

    await app.executor.tick(); // one step per idle wallet, side by side

    const spent = app.store.spentTodayUsd();
    expect(spent).toBeLessThanOrEqual(800 + 1e-6);
    expect(spent).toBeGreaterThan(799);
    expect((app.executor as unknown as { reserved: Map<string, unknown> }).reserved.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("/fund with two requests at once", () => {
  it("credits the free balance once", async () => {
    const w = await setupWallet();
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    await app.monitor.tick("mock");
    const s = await strategy(w.id, weekly);

    // Pricing the free balance takes a moment (a network call): that is the window in which the second request has read the same
    // free balance as the first and the first has not credited it yet.
    const valueUsd = app.prices.valueUsd.bind(app.prices);
    vi.spyOn(app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return valueUsd(chain, asset, amount);
    });

    const body = { asset: mUSD, amount: "max", runNow: false };
    const [x, y] = await Promise.all([
      call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, body),
      call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, body),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 400]);
    const credits = app.store.db.prepare("SELECT amount FROM credits WHERE strategy_id = ?").all(s.id) as { amount: string }[];
    expect(credits.map((c) => c.amount)).toEqual([usd(100).toString()]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("a stablecoin share next to a basket leg for the same stablecoin", () => {
  it("is merged into one trade instead of being dropped with its credits consumed", async () => {
    const w = await setupWallet();
    await strategy(w.id, {
      percentBps: 10_000,
      maxAssetsPerBuy: 5,
      items: [
        { token: mBTC, weightBps: 4000 },
        { token: mUSD, weightBps: 3000 },
        { token: CASH, weightBps: 3000 },
      ],
    });
    const created = await deposit(w.id, NATIVE, 2n * E18);
    const buys = created.filter((x) => x.kind === "auto_buy");
    expect(buys.map((x) => x.assetOut).sort()).toEqual([mBTC, mUSD].sort());
    // Every wei of the pot is in a trade.
    expect(buys.reduce((sum, x) => sum + BigInt(x.amountIn), 0n)).toBe(2n * E18);
    const stable = buys.find((x) => x.assetOut === mUSD)!;
    expect(BigInt(stable.amountIn)).toBe((12n * E18) / 10n); // 30% basket leg + 30% stablecoin share
    expect(app.store.getExecution(stable.id)!.params.cashMergedIn).toBe(((6n * E18) / 10n).toString());
    expect(app.store.openCredits(app.store.listStrategies()[0]!.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("forwarding the native coin that was bought", () => {
  const dest = "0x1111111111111111111111111111111111111111";

  async function withForwardingStrategy() {
    const w = await setupWallet();
    expect((await call("POST", "/api/address-book", { chain: "mock", address: dest, label: "Cold wallet", password: PASSWORD })).status).toBe(200);
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100)); // already on the wallet: not a deposit to any strategy
    await app.monitor.tick("mock");
    const s = await strategy(w.id, { destination: { mode: "forward", address: dest } });
    return { w, s };
  }

  it("never forwards more than was measured: an unmeasurable output counts at its guaranteed floor", async () => {
    const { w, s } = await withForwardingStrategy();
    const buy = app.store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      assetIn: mUSD,
      assetOut: NATIVE,
      amountIn: usd(100).toString(),
      toAddress: dest,
      params: {},
    })!;
    const mock = app.chains.mock;
    const real = mock.getTxStatus.bind(mock);
    vi.spyOn(mock, "getTxStatus").mockImplementation(async (signed, watch) => {
      const status = await real(signed, watch);
      return status.state === "confirmed" ? { ...status, amountOut: null } : status;
    });
    const done = await app.executor.drive(buy.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.minOut).not.toBeNull();
    expect(BigInt(done.expectedOut!)).toBeGreaterThan(BigInt(done.minOut!));
    expect(done.actualOut).toBe(done.minOut);

    const child = app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).items[0]!;
    expect(child.amountIn).toBe(done.minOut);
    const fwd = await app.executor.drive(child.id);
    expect(fwd.status, fwd.error ?? "").toBe("confirmed");
    expect(await mock.getBalance(dest, NATIVE)).toBe(BigInt(done.minOut!));
  });

  it("never dips into the gas reserve", async () => {
    const { w, s } = await withForwardingStrategy();
    const forward = (amount: bigint) =>
      app.store.insertExecution({
        kind: "forward",
        mode: "paper",
        status: "pending",
        chain: "mock",
        walletId: w.id,
        depositId: null,
        strategyId: s.id,
        parentId: null,
        assetIn: NATIVE,
        assetOut: null,
        amountIn: amount.toString(),
        toAddress: dest,
      })!;
    const reserve = (n: bigint) => app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: n.toString() } });

    reserve((4n * E18) / 10n); // the wallet holds 1 coin: 0.6 is free to forward
    const done = await app.executor.drive(forward((9n * E18) / 10n).id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.amountIn).toBe(((6n * E18) / 10n).toString());
    expect(await app.chains.mock.getBalance(dest, NATIVE)).toBe((6n * E18) / 10n);
    expect(publicExecution(done).note).toBe(`Kept 0.3 ${CHAINS.mock.nativeSymbol} on the wallet for network fees; it follows once the wallet has room`);

    reserve(5n * E18); // nothing is free at all: it waits for coin
    const stuck = await app.executor.drive(forward((1n * E18) / 10n).id, 4);
    expect(stuck.status).toBe("pending");
    expect(stuck.error).toMatch(/gas reserve/);
  });

  it("says what the reserve kept of the bought amount, also when a retry has to keep more", async () => {
    const { w, s } = await withForwardingStrategy();
    const reserve = (n: bigint) => app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: n.toString() } });
    const forward = (amount: bigint) =>
      app.store.insertExecution({
        kind: "forward",
        mode: "paper",
        status: "pending",
        chain: "mock",
        walletId: w.id,
        depositId: null,
        strategyId: s.id,
        parentId: null,
        assetIn: NATIVE,
        assetOut: null,
        amountIn: amount.toString(),
        toAddress: dest,
      })!;

    reserve((8n * E18) / 10n);
    const whole = await app.executor.drive(forward(E18 / 10n).id);
    expect(whole.status, whole.error ?? "").toBe("confirmed");
    expect(publicExecution(whole).note ?? null).toBeNull();

    const send = vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({ ok: false, error: "execution reverted" } as never);
    const row = forward((5n * E18) / 10n); // 0.9 is left, 0.8 of it reserved
    const failed = await app.executor.drive(row.id);
    expect(failed.status).toBe("failed");
    expect(publicExecution(failed).note).toMatch(/^Kept 0\.4\d* /);
    send.mockRestore();

    reserve((85n * E18) / 100n);
    expect((await call("POST", `/api/executions/${row.id}/retry`)).status).toBe(200);
    const done = await app.executor.drive(row.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(BigInt(done.amountIn)).toBeLessThan(BigInt(failed.amountIn));
    const kept = formatUnits((5n * E18) / 10n - BigInt(done.amountIn), CHAINS.mock.nativeDecimals);
    expect(publicExecution(done).note).toBe(`Kept ${kept} ${CHAINS.mock.nativeSymbol} on the wallet for network fees; it follows once the wallet has room`);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("an aggregator quote checked against our own prices", () => {
  async function quoted(shrink: bigint) {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const mock = app.chains.mock;
    const real = mock.quote.bind(mock);
    vi.spyOn(mock, "quote").mockImplementation(async (req) => {
      const q = await real(req);
      return { ...q, dex: "jupiter", expectedOut: q.expectedOut / shrink, minOut: q.minOut / shrink };
    });
    return { id: e!.id };
  }

  it("returns the money to the pot when the quoted output is far below what the input is worth", async () => {
    const { id } = await quoted(10n); // minOut shrinks with it, so the swap's own floor and simulation would not object
    const done = await app.executor.drive(id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/more than 3\.00% below our own prices.*returned to the pot/);
    expect(app.store.hasReturnedCredit(id)).toBe(true);
  });

  it("buys when the quote agrees with our prices", async () => {
    const { id } = await quoted(1n);
    expect((await app.executor.drive(id)).status).toBe("confirmed");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("a token the aggregator can't route (the Tech Future 20 incident)", () => {
  it("gives the buy's money back to the pot after one quote, instead of five retries and a failure that keeps it", async () => {
    const { JupiterError } = await import("../src/chains/solana/jupiter.ts");
    const w = await setupWallet();
    const s = await strategy(w.id, { percentBps: 10_000, triggerAssets: [mUSD] });
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const [leg] = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
    let quotes = 0;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async () => {
      quotes++;
      throw new JupiterError("Jupiter quote failed (HTTP 400): The token is not tradable", 400, "TOKEN_NOT_TRADABLE");
    });
    for (let i = 0; i < 10 && ["pending", "quoted"].includes(app.store.getExecution(leg!.id)!.status); i++) {
      app.store.updateExecution(leg!.id, { nextAttemptAt: 0 });
      await app.executor.drive(leg!.id, 1);
    }
    expect(quotes).toBe(1);
    expect(app.store.hasReturnedCredit(leg!.id)).toBe(true);
    const pot = app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n);
    expect(pot).toBe(usd(100));
  });
});

describe("the deposit guard once a deposit can be split over lanes (schema v19)", () => {
  const seedDeposit = (store: Store, db: Db) => {
    store.insertWallet({ id: "w1", chain: "mock", address: "0x1", label: "w", role: "deposit", secret: null });
    db.exec("INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES ('s1', 'w1', 'mock', 's', 1, '{}', 't', 't')");
    store.insertDeposit({
      chain: "mock",
      walletId: "w1",
      txHash: "0xaa",
      logIndex: 0,
      asset: mUSD,
      amount: "100",
      fromAddress: null,
      blockNumber: "1",
      blockTime: null,
      status: "confirmed",
      note: null,
      usdValue: null,
      simulated: false,
    });
    return store.db.prepare("SELECT id FROM deposits").get() as { id: string };
  };
  const credit = (store: Store, depositId: string, over: { reservedForLane?: "ethereum" | null } = {}) =>
    store.addCredit({ strategyId: "s1", walletId: "w1", depositId, asset: mUSD, amount: "10", ...over });

  it("allows one credit per lane for a deposit and still refuses the same part twice", () => {
    const db = openDb(":memory:");
    const store = new Store(db);
    const dep = seedDeposit(store, db);
    expect(credit(store, dep.id)).toBe(true);
    expect(credit(store, dep.id)).toBe(false);
    expect(credit(store, dep.id, { reservedForLane: "ethereum" })).toBe(true);
    expect(credit(store, dep.id, { reservedForLane: "ethereum" })).toBe(false);
    expect(store.openCredits("s1").map((c) => c.reservedForLane)).toEqual([null, "ethereum"]);
    closeDb(db);
  });

  it("keeps the credits of a database made before it, and its guard keeps working after the upgrade", () => {
    const path = join(dir, "old.sqlite");
    const first = openDb(path);
    const old = new Store(first);
    const dep = seedDeposit(old, first);
    expect(credit(old, dep.id)).toBe(true);
    // Back to the v18 shape: the guard on (deposit, strategy) alone, no lane column, no lanes table.
    first.exec(
      "DROP INDEX bridge_ops_strategy; DROP INDEX credits_transferred; ALTER TABLE credits DROP COLUMN transferred_from; DROP INDEX bridge_ops_lane; DROP INDEX bridge_ops_lane_payout; ALTER TABLE bridge_ops DROP COLUMN kind; ALTER TABLE bridge_ops DROP COLUMN strategy_id; ALTER TABLE bridge_ops DROP COLUMN provider; ALTER TABLE bridge_ops DROP COLUMN policy_hash; ALTER TABLE bridge_ops DROP COLUMN usd_value; ALTER TABLE bridge_ops DROP COLUMN mode",
    ); // v20: lane transfers
    first.exec(
      "ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd; DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; DROP TABLE strategy_lanes; DROP INDEX credits_deposit; CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL; ALTER TABLE credits DROP COLUMN reserved_for_lane; DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; ALTER TABLE bridge_ops DROP COLUMN arrival_erased; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 18",
    );
    closeDb(first);

    const upgraded = openDb(path);
    const store = new Store(upgraded);
    expect(store.openCredits("s1")).toMatchObject([{ amount: "10", reservedForLane: null }]);
    expect(credit(store, dep.id)).toBe(false);
    expect(credit(store, dep.id, { reservedForLane: "ethereum" })).toBe(true);
    expect(store.openCredits("s1")).toHaveLength(2);
    closeDb(upgraded);
  });
});
