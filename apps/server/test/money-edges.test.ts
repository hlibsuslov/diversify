import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { walletTurn } from "../src/lib/wallet-turn.ts";
import { Executor } from "../src/engine/executor.ts";
import { stuckOperations } from "../src/engine/stuck.ts";
import { PICK_UPS_KEY, resumePickUps } from "../src/engine/switch-on.ts";
import type { ExecutionRow } from "../src/db/store.ts";

// Regression tests for the faults at the edges of the money engine (review of 2026-12-22): each one fails before its fix.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const weekly = { mode: "interval", every: "week", atUtc: "00:00", weekday: (new Date().getUTCDay() + 3) % 7 };
const usd = (n: number) => BigInt(n) * 10n ** 6n;

let dir: string;
let letGo = () => {};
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
  dir = mkdtempSync(join(tmpdir(), "diversify-money-edges-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a confirmed buy keeps its forward", () => {
  async function forwarding(): Promise<{ id: string; dest: string }> {
    const w = await setupWallet();
    const dest = `0x${"c0".repeat(20)}`;
    expect((await call("POST", "/api/address-book", { chain: "mock", address: dest, label: "Cold", password: PASSWORD })).status).toBe(200);
    await strategy(w.id, { destination: { mode: "forward", address: dest } });
    const [e] = await deposit(w.id, mUSD, usd(100));
    return { id: e!.id, dest };
  }
  const forwardsOf = (id: string) => app.store.childExecutions([id]).filter((c) => c.kind === "forward");
  const restarted = () => new Executor(app as unknown as ConstructorParameters<typeof Executor>[0]);

  it("when the process stops right after the confirmation", async () => {
    const { id } = await forwarding();
    // The price read after the confirmation never returns: nothing after it runs.
    const real = app.prices.valueUsd.bind(app.prices);
    vi.spyOn(app.prices, "valueUsd").mockImplementation((chain, asset, amount) =>
      app.store.getExecution(id)!.status === "confirmed" ? new Promise<never>(() => {}) : real(chain, asset, amount),
    );
    void app.executor.drive(id);
    await vi.waitFor(() => expect(app.store.getExecution(id)!.status).toBe("confirmed"));
    expect(forwardsOf(id)).toMatchObject([{ status: "pending", amountIn: app.store.getExecution(id)!.actualOut }]);
  });

  it("but not to an address taken out of the address book while the transfer was simulated", async () => {
    const { id, dest } = await forwarding();
    await app.executor.drive(id);
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (...args) => {
      const result = await simulate(...args);
      app.store.setKv(BOOK_KEY, []);
      return result;
    });
    const sent = vi.spyOn(app.chains.mock, "broadcast");
    const forward = await app.executor.drive(forwardsOf(id)[0]!.id);
    expect(forward.txs).toEqual([]);
    expect(forward.error).toMatch(/address book/);
    expect(sent).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(dest, mBTC)).toBe(0n);
  });

  describe("an older version lost it: the bought tokens may have left outside the engine, so the owner decides", () => {
    /** The buy as an older version left it: confirmed, with no forward. */
    async function lost() {
      const { id } = await forwarding();
      await app.executor.drive(id);
      app.store.db.prepare("DELETE FROM executions WHERE parent_id = ?").run(id);
      app.store.db.prepare("UPDATE executions SET params = json_remove(params, '$.simulated') WHERE id = ?").run(id); // real money
      return { buy: app.store.getExecution(id)! };
    }
    const stuck = () => stuckOperations(app.store, Date.now(), { vaultUnlocked: true });
    const expectLeftToTheOwner = (buy: ExecutionRow) => {
      restarted().recover();
      expect(forwardsOf(buy.id)).toEqual([]);
      expect(stuck()).toMatchObject([{ id: buy.id, kind: "transfer", reason: "not_delivered", action: "dismiss", asset: mBTC, amount: buy.actualOut }]);
    };

    it("nothing recorded speaks against it: still listed, not sent", async () => {
      const { buy } = await lost();
      expectLeftToTheOwner(buy);
      expectLeftToTheOwner(buy);
    });

    it("dismissed by the owner: listed no more, and not sent", async () => {
      const { buy } = await lost();
      const dismiss = () => call("POST", `/api/diagnostics/scan-gaps/${buy.id}/dismiss`);
      expect((await dismiss()).status).toBe(200);
      expect(stuck()).toEqual([]);
      restarted().recover();
      expect(forwardsOf(buy.id)).toEqual([]);
      expect((await dismiss()).status).toBe(404);
    });
  });

  it.each(["direct", "none"])("but never gets one when it was delivered as %s", async (delivery) => {
    const { id } = await forwarding();
    await app.executor.drive(id);
    app.store.db.prepare("DELETE FROM executions WHERE parent_id = ?").run(id);
    app.store.db.prepare("UPDATE executions SET delivery = ? WHERE id = ?").run(delivery, id);
    restarted().recover();
    expect(forwardsOf(id)).toEqual([]);
  });
});

describe("strategies on one wallet never promise more than a deposit", () => {
  type Over = Strategy & { overAllocated: { walletId: string; percentBps: number }[] };
  const body = async (walletId: string, patch: Record<string, unknown> = {}) => {
    const { body: basket } = await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    return { name: "Second", enabled: true, walletId, percentBps: 5000, triggerAssets: ["*"], allocation: { mode: "basket", basketId: basket.id }, ...patch };
  };

  it("refuses a new one over 100%, saves it when it is off, and refuses turning it on", async () => {
    const w = await setupWallet();
    await strategy(w.id, { name: "First", percentBps: 6000, triggerAssets: ["*"] });
    const refused = await call<{ error: { code: string; message: string } }>("POST", "/api/strategies", await body(w.id));
    expect(refused).toMatchObject({ status: 409 });
    expect(JSON.stringify(refused.body)).toContain("Together with First this strategy would take 110% of the same deposits on this wallet");
    expect(app.store.listStrategies()).toHaveLength(1);

    const off = await call<Strategy>("POST", "/api/strategies", await body(w.id, { enabled: false }));
    expect(off.status).toBe(200);
    expect((await call("PATCH", `/api/strategies/${off.body.id}`, { enabled: true })).status).toBe(409);
    expect(app.store.getStrategy(off.body.id)!.enabled).toBe(false);
    expect((await call("PUT", `/api/strategies/${off.body.id}`, await body(w.id, { percentBps: 4000 }))).status).toBe(200);
  });

  it("counts per asset: two that take different coins may each take all of theirs", async () => {
    const w = await setupWallet();
    await strategy(w.id, { percentBps: 10_000, triggerAssets: [mUSD] });
    expect((await call("POST", "/api/strategies", await body(w.id, { percentBps: 10_000, triggerAssets: [NATIVE] }))).status).toBe(200);
    expect((await call("POST", "/api/strategies", await body(w.id, { percentBps: 1, triggerAssets: ["*"] }))).status).toBe(409);
  });

  it("refuses a basket edit that makes two strategies take the same coin", async () => {
    const w = await setupWallet();
    const items = [
      { token: mBTC, weightBps: 5000 },
      { token: mUSD, weightBps: 5000 },
    ];
    // It holds mUSD, so it takes none of the deposits in it.
    const first = await strategy(w.id, { name: "First", percentBps: 10_000, triggerAssets: ["*"], items });
    await strategy(w.id, { name: "Second", percentBps: 10_000, triggerAssets: [mUSD] });
    const { basketId } = first.allocation as { basketId: string };
    const edit = { name: "Test basket", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] };
    expect(await call("PUT", `/api/baskets/${basketId}`, edit)).toMatchObject({ status: 409, body: { error: "over_allocated" } });
    expect(app.store.getBasket(basketId)!.items).toHaveLength(2);
    expect((await call("PATCH", `/api/strategies/${first.id}`, { enabled: false })).status).toBe(200);
    expect((await call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
  });

  it("over 100% already: a basket edit that makes one take another coin too is still refused", async () => {
    const w = await setupWallet();
    const mETH = MOCK_TOKENS.map((t) => t.address).find((a) => a !== mUSD && a !== mBTC)!;
    const items = [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ];
    const first = await strategy(w.id, { name: "First", percentBps: 10_000, triggerAssets: ["*"], items });
    const input = await body(w.id, { enabled: false, percentBps: 10_000 });
    const second = (await call<Strategy>("POST", "/api/strategies", input)).body;
    const { basketId } = second.allocation as { basketId: string };
    expect((await call("PUT", `/api/baskets/${basketId}`, { name: "B", chain: "mock", items: [{ token: mUSD, weightBps: 10_000 }] })).status).toBe(200);
    app.store.setStrategyEnabled(second.id, true); // as an older version saved it
    // mBTC is First's own token: only Second takes deposits in it, until First's basket drops it.
    const edit = { name: "Test basket", chain: "mock", items: [{ token: mETH, weightBps: 10_000 }] };
    const firstBasket = (first.allocation as { basketId: string }).basketId;
    expect(await call("PUT", `/api/baskets/${firstBasket}`, edit)).toMatchObject({ status: 409, body: { error: "over_allocated" } });
    const { id: _, ...asIs } = app.store.getStrategy(first.id)!;
    const other = (await call<{ id: string }>("POST", "/api/baskets", { ...edit, name: "Without mBTC" })).body;
    const moved = { ...asIs, allocation: { mode: "basket", basketId: other.id } };
    expect(await call("PUT", `/api/strategies/${first.id}`, moved)).toMatchObject({ status: 409, body: { error: "over_allocated" } });
    const reweighted = [
      { token: mBTC, weightBps: 4000 },
      { token: mETH, weightBps: 6000 },
    ];
    expect((await call("PUT", `/api/baskets/${firstBasket}`, { ...edit, items: reweighted })).status).toBe(200);
  });

  it("leaves stored ones running, says so, and takes an edit that doesn't make it worse", async () => {
    const w = await setupWallet();
    const a = await strategy(w.id, { percentBps: 10_000, triggerAssets: ["*"] });
    const input = await body(w.id, { enabled: false, percentBps: 10_000 });
    const b = (await call<Strategy>("POST", "/api/strategies", input)).body;
    app.store.setStrategyEnabled(b.id, true); // as an older version saved it
    for (const id of [a.id, b.id]) {
      const got = (await call<Over>("GET", `/api/strategies/${id}`)).body;
      expect(got).toMatchObject({ enabled: true, overAllocated: [{ walletId: w.id, percentBps: 20_000 }] });
    }
    expect((await call("PUT", `/api/strategies/${b.id}`, { ...input, enabled: true, name: "Renamed", percentBps: 9000 })).status).toBe(200);
    expect((await call("PUT", `/api/strategies/${b.id}`, { ...input, enabled: true, percentBps: 9500 })).status).toBe(409);
  });
});

describe("a deposit first seen after the age limit", () => {
  it("is not invested by itself, and the owner is told so instead of 'Deposit'", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, { triggerAssets: [mUSD] });
    const at = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(at - 25 * 3_600_000);
    app.chains.mock.injectDeposit(w.address, mUSD, usd(10));
    vi.mocked(Date.now).mockRestore();
    await app.monitor.tick("mock");

    expect(app.store.openCredits(s.id)).toEqual([]);
    const { items } = (await call<{ items: { tooOld?: boolean; status: string; amount: string }[] }>("GET", "/api/deposits")).body;
    expect(items[0]).toMatchObject({ status: "ignored", tooOld: true, amount: usd(10).toString() });
    const told = app.store.listEvents({ limit: 100 }).filter((e) => e.type.startsWith("deposit") && (e.data as { depositId?: string }).depositId);
    expect(told.filter((e) => e.message.includes("mUSD"))).toMatchObject([
      {
        type: "deposit.too_old",
        level: "warn",
        message: "10 mUSD on Deposits was first seen more than 24 h after it arrived, so it is not invested by itself: use 'Use wallet balance' to invest it",
      },
    ]);
    // What it says to do works: the money is free on the wallet.
    const funding = (await call<{ asset: string; available: string }[]>("GET", `/api/strategies/${s.id}/funding`)).body;
    expect(funding.find((f) => f.asset === mUSD)?.available).toBe(usd(10).toString());
  });
});

describe("turning a strategy on", () => {
  const pot = (id: string) => app.store.openCredits(id).reduce((n, c) => n + BigInt(c.amount), 0n);
  const drain = (address: string, amount: bigint, from = app) => {
    const mock = from.chains.mock as unknown as { credit(to: string, asset: string, amount: bigint): void };
    mock.credit(address, mUSD, -amount);
  };
  async function offWith(...amounts: number[]) {
    const w = await setupWallet();
    const s = await strategy(w.id, { enabled: false, percentBps: 10_000, triggerAssets: [mUSD], schedule: weekly });
    for (const n of amounts) {
      app.chains.mock.injectDeposit(w.address, mUSD, usd(n));
      await app.monitor.tick("mock");
    }
    return { w, s };
  }
  const turnOn = async (id: string) => expect((await call("PATCH", `/api/strategies/${id}`, { enabled: true })).status).toBe(200);

  const toldShort = () =>
    app.store.listEvents({ limit: 50 }).some((e) => e.level === "warn" && e.message.includes("could not pick up 1 earlier deposit in full"));

  it("credits missed deposits while their money is there", async () => {
    const { s } = await offWith(10, 5);
    await turnOn(s.id);
    expect(pot(s.id)).toBe(usd(15));
  });

  it("a withdrawal that happened only on paper took nothing: the deposit is credited", async () => {
    const { w, s } = await offWith(10);
    app.store.insertExecution({
      ...{ kind: "withdraw", mode: "paper", status: "confirmed", chain: "solana", walletId: w.id, depositId: null, strategyId: null, parentId: null },
      ...{ assetIn: mUSD, assetOut: null, amountIn: usd(1).toString(), toAddress: null },
    });
    await turnOn(s.id);
    expect(pot(s.id)).toBe(usd(10));
  });

  it("a withdrawal waiting to be made on paper takes nothing either", async () => {
    const { w, s } = await offWith(10);
    app.store.insertExecution({
      ...{ kind: "withdraw", mode: "paper", status: "pending", chain: "solana", walletId: w.id, depositId: null, strategyId: null, parentId: null },
      ...{ assetIn: mUSD, assetOut: null, amountIn: usd(10).toString(), toAddress: null, params: { runMode: "paper" } },
    });
    await turnOn(s.id);
    expect(pot(s.id)).toBe(usd(10));
  });

  it.each(["PATCH", "PUT"] as const)("the engine stopped before they were credited (%s): the next start does it, once", async (method) => {
    const { w, s } = await offWith(10);
    // The wallet's turn never comes in this process.
    const stopped = walletTurn(w.id, () => new Promise<void>((resolve) => (letGo = resolve)));
    const { id: _, ...input } = app.store.getStrategy(s.id)!;
    const on = call(method, `/api/strategies/${s.id}`, method === "PATCH" ? { enabled: true } : { ...input, enabled: true });
    await vi.waitFor(() => expect(app.store.getStrategy(s.id)!.enabled).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pot(s.id)).toBe(0n);
    const copy = join(dir, "stopped.sqlite");
    app.store.db.prepare("VACUUM INTO ?").run(copy);
    letGo();
    await Promise.all([stopped, on]);

    const next = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }), { dbPath: copy });
    try {
      drain(w.address, -usd(10), next); // the simulator keeps balances in memory only
      const credited = () => next.store.openCredits(s.id).reduce((n, c) => n + BigInt(c.amount), 0n);
      expect(credited()).toBe(0n);
      await resumePickUps(next);
      expect(credited()).toBe(usd(10));
      expect(next.store.getKv(PICK_UPS_KEY)).toEqual([]);
      await resumePickUps(next);
      expect(credited()).toBe(usd(10));
    } finally {
      // The pick-up started a round of buys: as at a shutdown, it ends before the database closes.
      await next.scheduler.drain(2_000);
      next.stop();
    }
  });

  it("a wallet that is not scanned any more counts as not read", async () => {
    const { w } = await offWith(10);
    app.store.db.prepare("UPDATE wallets SET enabled = 0 WHERE id = ?").run(w.id);
    expect(await app.monitor.rescan(app.store.getWallet(w.id)!)).toBe(false);
  });

  it("credits nothing for money that has left, and says so", async () => {
    const { w, s } = await offWith(10);
    drain(w.address, usd(10));
    await turnOn(s.id);
    expect(pot(s.id)).toBe(0n);
    expect(toldShort()).toBe(true);
  });

  it("credits up to what is free, oldest first, and not what another pot claims", async () => {
    const { w, s } = await offWith(10, 5);
    drain(w.address, usd(2));
    const other = await strategy(w.id, { name: "Other", enabled: false, schedule: weekly });
    app.store.addCredit({ strategyId: other.id, walletId: w.id, depositId: null, asset: mUSD, amount: usd(1).toString() });
    await turnOn(s.id);
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([usd(10).toString(), usd(2).toString()]);
    // The details of the second deposit show the $2, not the $5 of its share.
    const second = app.store.db.prepare("SELECT id FROM deposits WHERE amount = ?").get(usd(5).toString()) as { id: string };
    const split = (await call<{ strategies: { strategyId: string; parts: { usd: number }[] }[] }>("GET", `/api/deposits/${second.id}/split`)).body;
    expect(split.strategies.find((x) => x.strategyId === s.id)!.parts.map((p) => p.usd)).toEqual([2]);
  });

  describe("a new deposit is on the balance, not scanned yet", () => {
    /** The new 10 are credited once, by the scan, however often it runs, and the old deposit's money is not taken from them. */
    async function onThenScanned(w: Wallet, s: Strategy) {
      app.chains.mock.injectDeposit(w.address, mUSD, usd(10));
      await turnOn(s.id);
      expect(pot(s.id)).toBe(usd(10));
      expect(toldShort()).toBe(true);
      await app.monitor.tick("mock");
      expect(pot(s.id)).toBe(usd(10));
    }

    it("and the old one was sent away outside the engine", async () => {
      const { w, s } = await offWith(10);
      drain(w.address, usd(10));
      await onThenScanned(w, s);
    });

    it.each(["withdraw", "manual_buy"] as const)("and the old one left with a %s", async (kind) => {
      const { w, s } = await offWith(10);
      drain(w.address, usd(10));
      app.store.insertExecution({
        ...{ kind, mode: "live", status: "confirmed", chain: "mock", walletId: w.id, depositId: null, strategyId: null, parentId: null },
        ...{ assetIn: mUSD, assetOut: null, amountIn: usd(10).toString(), toAddress: null },
      });
      await onThenScanned(w, s);
    });

    it("and the old one was put into a pot by hand and spent", async () => {
      const { w, s } = await offWith(10);
      const other = await strategy(w.id, { name: "Other", enabled: false, schedule: weekly });
      app.store.addCredit({ strategyId: other.id, walletId: w.id, depositId: null, asset: mUSD, amount: usd(10).toString(), note: "From wallet balance" });
      drain(w.address, usd(10));
      app.store.db.prepare("UPDATE credits SET amount = '0' WHERE strategy_id = ?").run(other.id);
      await onThenScanned(w, s);
    });

    it("and another strategy, off by now, took the old one", async () => {
      const w = await setupWallet();
      const s = await strategy(w.id, { enabled: false, percentBps: 10_000, triggerAssets: [mUSD], schedule: weekly });
      const other = await strategy(w.id, { name: "Other", percentBps: 10_000, triggerAssets: [mUSD], schedule: weekly });
      app.chains.mock.injectDeposit(w.address, mUSD, usd(10));
      await app.monitor.tick("mock");
      expect(pot(other.id)).toBe(usd(10));
      expect((await call("PATCH", `/api/strategies/${other.id}`, { enabled: false })).status).toBe(200);
      await onThenScanned(w, s);
    });
  });

  it("picks up the same when it is turned on by an edit", async () => {
    const { s } = await offWith(10);
    const { id: _, ...input } = app.store.getStrategy(s.id)!;
    expect((await call("PUT", `/api/strategies/${s.id}`, { ...input, enabled: true })).status).toBe(200);
    expect(pot(s.id)).toBe(usd(10));
  });

  it("a later 'off' wins over an 'on' still reading the balance", async () => {
    const { s } = await offWith(10);
    let answer = () => {};
    const real = app.chains.mock.getBalance.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "getBalance").mockImplementation(async (...args) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return real(...args);
    });
    const on = turnOn(s.id);
    await vi.waitFor(() => expect(app.chains.mock.getBalance).toHaveBeenCalled());
    expect((await call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    answer();
    await on;
    expect(app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(pot(s.id)).toBe(0n);
  });

  it("a token whose balance can't be read keeps nothing else back", async () => {
    const { w, s } = await offWith(10);
    app.chains.mock.injectDeposit(w.address, mBTC, 1n);
    await app.monitor.tick("mock");
    const real = app.chains.mock.getBalance.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "getBalance").mockImplementation((address, asset) =>
      asset === mBTC ? Promise.reject(new Error("reverted")) : real(address, asset),
    );
    await turnOn(s.id);
    expect(pot(s.id)).toBe(usd(10));
  });

  it("waits for the wallet's turn: a claim made in it counts", async () => {
    const { w, s } = await offWith(10);
    const other = await strategy(w.id, { name: "Other", enabled: false, schedule: weekly });
    let finish = () => {};
    const turn = walletTurn(w.id, async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      app.store.addCredit({ strategyId: other.id, walletId: w.id, depositId: null, asset: mUSD, amount: usd(4).toString() });
    });
    const on = turnOn(s.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    finish();
    await Promise.all([turn, on]);
    expect(pot(s.id)).toBe(usd(6));
  });
});
