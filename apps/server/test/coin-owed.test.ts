import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { fundingSources } from "../src/api/funding.ts";
import { boughtCoinHeld } from "../src/engine/coin-owed.ts";
import { stuckOperations } from "../src/engine/stuck.ts";
import { inMotion, walletClaims } from "../src/engine/wallet-claims.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { publicExecution } from "../src/db/store.ts";

// Coin a strategy bought is owed or held: the gas reserve, fees and "free money" must not swallow it.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(n) * 10n ** 6n;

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
  dir = mkdtempSync(join(tmpdir(), "diversify-coin-owed-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const mock = () => app.chains.mock;
const COLD = "0x1111111111111111111111111111111111111111";
const setReserve = (n: bigint) => app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: n.toString() } });
const balance = (address: string) => mock().getBalance(address, NATIVE);
const forwards = () => app.store.listExecutions({ kind: "forward", limit: 50, offset: 0 }).items.reverse();
/** Runs a waiting execution as if its next look were due. */
const look = (id: string) => {
  app.store.updateExecution(id, { nextAttemptAt: 0 });
  return app.executor.drive(id, 4);
};

/** A strategy, and buys of the chain's coin it made; `to` is where they are delivered (null: they stay). */
async function buyer(to: string | null) {
  const w = await setupWallet();
  if (to) expect((await call("POST", "/api/address-book", { chain: "mock", address: to, label: "Cold", password: PASSWORD })).status).toBe(200);
  mock().injectDeposit(w.address, mUSD, usd(500)); // there before the strategy: no deposit of its own
  await app.monitor.tick("mock");
  const s = await strategy(w.id, { destination: to ? { mode: "forward", address: to } : { mode: "hold" } });
  const buy = async (amount = 100, kind: "auto_buy" | "manual_buy" = "auto_buy") => {
    const e = app.store.insertExecution({
      kind,
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: kind === "auto_buy" ? s.id : null,
      parentId: null,
      assetIn: mUSD,
      assetOut: NATIVE,
      amountIn: usd(amount).toString(),
      toAddress: to,
      params: {},
    })!;
    const done = await app.executor.drive(e.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    return { ...done, got: BigInt(done.actualOut!) };
  };
  return { w, s, buy };
}

/** A buy whose transfer could send only a third: the rest is owed. */
async function cutForward(kind: "auto_buy" | "manual_buy" = "auto_buy") {
  const { w, s, buy } = await buyer(COLD);
  const b = await buy(100, kind);
  const reserve = (await balance(w.address)) - b.got / 3n;
  setReserve(reserve);
  const first = await app.executor.drive(forwards()[0]!.id);
  expect(first.status, first.error ?? "").toBe("confirmed");
  return { w, s, buy, b, reserve, first, rest: forwards()[1]! };
}

describe("bought coin that the gas reserve keeps back", () => {
  it("stays owed to the recipient and follows once the wallet has room, once, without touching the reserve", async () => {
    const { w, b, reserve, first, rest } = await cutForward();
    expect(BigInt(first.amountIn)).toBe(b.got / 3n);
    expect(rest).toMatchObject({ kind: "forward", status: "pending", parentId: first.id, toAddress: COLD, amountIn: (b.got - b.got / 3n).toString() });
    expect(publicExecution(first).note).toMatch(/^Kept \S+ MOCK on the wallet for network fees; it follows once the wallet has room$/);
    expect(app.store.buyBehind(app.store.getExecution(rest.id)!)?.id).toBe(b.id);

    // No room: it waits as long as it takes, no attempt used, and is neither stuck nor free money.
    for (let i = 0; i < 8; i++) expect((await look(rest.id)).status).toBe("pending");
    expect(app.store.getExecution(rest.id)).toMatchObject({ attempts: 0, params: { waitingFor: "reserve" } });
    expect(stuckOperations(app.store, Date.now() + 24 * 3_600_000, { vaultUnlocked: true })).toEqual([]);
    expect(inMotion(app.store, w.id)).toBe(false);
    expect(walletClaims(app.store, w.id).get(NATIVE)).toBe(BigInt(rest.amountIn));

    // A restart changes nothing: one rest, not sent twice.
    app.executor.recover();
    expect(forwards()).toHaveLength(2);
    mock().injectDeposit(w.address, NATIVE, E18);
    const sent = await look(rest.id);
    expect(sent.status, sent.error ?? "").toBe("confirmed");
    expect(await balance(COLD)).toBe(b.got);
    expect(await balance(w.address)).toBeGreaterThanOrEqual(reserve);
    expect(forwards()).toHaveLength(2);
    expect(publicExecution(app.store.getExecution(first.id)!).note).toMatch(/^Kept \S+ MOCK on the wallet for network fees and sent it later$/);
  });

  it("is written in the transaction that confirms the transfer: a stop there loses neither", async () => {
    const { w, buy } = await buyer(COLD);
    const b = await buy();
    setReserve((await balance(w.address)) - b.got / 3n);
    const id = forwards()[0]!.id;
    await app.executor.drive(id, 1);
    const real = app.store.insertExecution.bind(app.store);
    const stop = vi.spyOn(app.store, "insertExecution").mockImplementation(() => {
      throw new Error("stopped");
    });
    await app.executor.drive(id, 1);
    expect(stop).toHaveBeenCalled();
    expect(app.store.getExecution(id)!.status).toBe("submitted");
    stop.mockImplementation(real);
    app.store.updateExecution(id, { nextAttemptAt: 0 });
    await app.executor.drive(id);
    expect(forwards().map((e) => e.status)).toEqual(["confirmed", "pending"]);
    expect(forwards().reduce((sum, e) => sum + BigInt(e.amountIn), 0n)).toBe(b.got);
  });

  it("stays there when the wallet of ours it was owed to was deleted since: its key is gone", async () => {
    const to = await setupWallet("Savings");
    const { w, buy } = await buyer(to.address);
    const b = await buy();
    setReserve((await balance(w.address)) - b.got / 3n);
    const { id } = forwards()[0]!;
    await app.executor.drive(id, 1);
    app.store.removeWallet(to.id);
    expect((await look(id)).status).toBe("confirmed");
    expect(forwards()).toHaveLength(1);
    expect(publicExecution(app.store.getExecution(id)!).note).toMatch(/^Kept \S+ MOCK on the wallet for network fees$/);
    expect(app.store.listEvents({ type: "forward.recipient_removed", limit: 5 })).toMatchObject([{ data: { executionId: id, to: to.address } }]);
    app.executor.recover();
    expect(forwards()).toHaveLength(1);
  });

  it("a transfer with no room at all waits instead of ending", async () => {
    const { w, buy } = await buyer(COLD);
    const b = await buy();
    setReserve(5n * E18);
    const id = forwards()[0]!.id;
    const waiting = await app.executor.drive(id, 4);
    expect(waiting).toMatchObject({ status: "pending", amountIn: b.got.toString(), error: "Waiting for more MOCK: what was bought is within the gas reserve" });
    expect(waiting.nextAttemptAt).toBeGreaterThan(Date.now());
    mock().injectDeposit(w.address, NATIVE, 5n * E18);
    expect((await look(id)).status).toBe("confirmed");
    expect(await balance(COLD)).toBe(b.got);
  });

  it("is not paid out of the coin of the wallet's pots", async () => {
    const { w, s, rest } = await cutForward();
    mock().injectDeposit(w.address, NATIVE, 3n * E18);
    app.store.addCredit({
      strategyId: s.id,
      walletId: w.id,
      depositId: null,
      asset: NATIVE,
      amount: (await balance(w.address)).toString(),
      note: "a pot",
      simulated: false,
    });
    expect((await look(rest.id)).status).toBe("pending");
    expect((await balance(COLD)) > 0n).toBe(true);
  });

  it("does not go alone while its fee is out of proportion; the next transfer takes it along", async () => {
    const { w, b, reserve, first, rest, buy } = await cutForward();
    const real = mock().estimateTransferFee.bind(mock());
    vi.spyOn(mock(), "estimateTransferFee").mockImplementation(async (...a) => ({ ...(await real(...a)), fee: BigInt(rest.amountIn) / 10n }));
    mock().injectDeposit(w.address, NATIVE, E18);
    expect(await look(rest.id)).toMatchObject({ status: "pending", error: expect.stringContaining("the network fee is too large") });

    const next = await buy(50);
    expect(app.store.getExecution(rest.id)).toMatchObject({ status: "cancelled", error: "Sent together with a later transfer to the same address" });
    const both = forwards().at(-1)!;
    expect(publicExecution(app.store.getExecution(first.id)!).note).toMatch(/it follows/); // not sent yet: the one that took it along may fail
    expect(both.amountIn).toBe((next.got + BigInt(rest.amountIn)).toString());
    expect(publicExecution(both).note).toMatch(/^Includes \S+ MOCK kept earlier for network fees$/);
    expect((await app.executor.drive(both.id)).status).toBe("confirmed");
    expect(await balance(COLD)).toBe(b.got + next.got);
    expect(await balance(w.address)).toBeGreaterThanOrEqual(reserve);
    expect(publicExecution(app.store.getExecution(first.id)!).note).toMatch(/sent it later$/);
  });

  it("is not forgotten when an attempt that could send all of it is not sent, and the next can send only a part again", async () => {
    const { w, buy } = await buyer(COLD);
    const b = await buy();
    const coin = await balance(w.address);
    const id = forwards()[0]!.id;
    setReserve(coin - b.got / 3n);
    const refused = vi.spyOn(mock(), "simulate").mockResolvedValue({ ok: false, error: "execution reverted" } as never);
    expect(await app.executor.drive(id)).toMatchObject({ status: "failed", amountIn: (b.got / 3n).toString() });
    refused.mockRestore();
    app.store.updateExecution(id, { status: "pending", nextAttemptAt: 0 });
    // Room for all of it now, and the node fails while the transfer is built.
    setReserve(1n);
    const build = vi.spyOn(mock(), "buildTransfer").mockRejectedValueOnce(new Error("fetch failed"));
    await app.executor.drive(id, 1);
    expect(build).toHaveBeenCalled();
    build.mockRestore();
    setReserve(coin - b.got / 3n);
    expect((await look(id)).status).toBe("confirmed");
    expect(forwards().map((e) => e.status)).toEqual(["confirmed", "pending"]);
    expect(forwards().reduce((sum, e) => sum + BigInt(e.amountIn), 0n)).toBe(b.got);
    expect(publicExecution(app.store.getExecution(id)!).note).toMatch(/it follows/);
  });

  it("waiting for a week is shown to the owner, who can add coin or cancel it", async () => {
    const { rest } = await cutForward("manual_buy");
    const day = 24 * 3_600_000;
    const listed = (days: number) => stuckOperations(app.store, Date.now() + days * day, { vaultUnlocked: true });
    expect(listed(6)).toEqual([]);
    expect(listed(8)).toMatchObject([{ id: rest.id, kind: "transfer", reason: "needs_gas", action: "add_gas" }]);
    expect((await call("POST", `/api/executions/${rest.id}/cancel`)).status).toBe(200);
    expect(listed(8)).toEqual([]);
  });

  it("of a closed strategy stays on the wallet and stops waiting", async () => {
    const { s, first, rest } = await cutForward();
    app.store.db.prepare("UPDATE strategies SET lifecycle = 'archived' WHERE id = ?").run(s.id);
    expect(await look(rest.id)).toMatchObject({ status: "skipped", error: expect.stringContaining("the strategy is closed") });
    expect(publicExecution(app.store.getExecution(first.id)!).note).toMatch(/for network fees$/);
  });

  it("of a buy the owner sent to another address is the owner's too", async () => {
    const { w, rest } = await cutForward("manual_buy");
    mock().injectDeposit(w.address, NATIVE, E18);
    app.store.db
      .prepare("UPDATE executions SET params = json_set(params, '$.apiSend', json(?)) WHERE kind = 'manual_buy'")
      .run(JSON.stringify({ keyId: "gone", usd: 1 }));
    expect((await look(rest.id)).status).toBe("cancelled"); // its key was revoked: the rest goes no more than the transfer would
  });
});

describe("coin kept back by a version that recorded nothing", () => {
  /** As 2026-12-22 on production: the buy received more than its confirmed transfer sent, and no row says so. */
  async function unrecorded() {
    const cut = await cutForward();
    app.store.db.prepare("DELETE FROM executions WHERE id = ?").run(cut.rest.id);
    app.store.db.prepare("UPDATE executions SET params = '{}' WHERE id = ?").run(cut.first.id);
    return cut;
  }

  it("is owed after the start, and is sent once", async () => {
    const { w, b, first } = await unrecorded();
    const listed = () => stuckOperations(app.store, Date.now() + 24 * 3_600_000, { vaultUnlocked: true });
    expect(listed()).toEqual([]); // its transfer exists: not a buy without one
    app.executor.recover();
    app.executor.recover();
    expect(listed()).toEqual([]);
    expect(forwards()).toHaveLength(2);
    const rest = forwards()[1]!;
    expect(rest).toMatchObject({ status: "pending", parentId: first.id, toAddress: COLD, amountIn: (b.got - BigInt(first.amountIn)).toString() });
    expect(publicExecution(app.store.getExecution(first.id)!).note).toMatch(/it follows once the wallet has room$/);
    mock().injectDeposit(w.address, NATIVE, E18);
    expect((await look(rest.id)).status).toBe("confirmed");
    app.executor.recover();
    expect(forwards()).toHaveLength(2);
    expect(await balance(COLD)).toBe(b.got);
  });

  it("is left alone when it may be gone or its recipient changed", async () => {
    const { w, s, first } = await unrecorded();
    const none = () => {
      app.executor.recover();
      expect(forwards()).toHaveLength(1);
    };
    const moved = app.store.insertExecution({
      ...app.store.getExecution(first.id)!,
      kind: "withdraw",
      status: "confirmed",
      parentId: null,
      strategyId: null,
      walletId: w.id,
      params: {},
    })!;
    none();
    app.store.db.prepare("DELETE FROM executions WHERE id = ?").run(moved.id);
    app.store.db.prepare("UPDATE strategies SET lifecycle = 'archived' WHERE id = ?").run(s.id);
    none();
  });

  it("does not take a transfer that sent everything for one", async () => {
    const { buy } = await buyer(COLD);
    await buy();
    setReserve(1n);
    expect((await app.executor.drive(forwards()[0]!.id)).status).toBe("confirmed");
    app.executor.recover();
    expect(forwards()).toHaveLength(1);
  });
});

describe("bought coin that stays on the wallet", () => {
  it("is never offered as free money", async () => {
    const { w, s, buy } = await buyer(null);
    setReserve(E18 / 10n);
    const free = async () => BigInt((await fundingSources(app, app.store.getStrategy(s.id)!)).find((f) => f.asset === NATIVE)?.available ?? "0");
    const before = await free();
    expect(before).toBeGreaterThan(0n);
    const fee = await balance(w.address);
    const b = await buy();
    expect(boughtCoinHeld(app.store, w.id)).toBe(b.got);
    expect(await free()).toBe(before + (await balance(w.address)) - fee - b.got); // only the buy's own fee is gone
  });

  it("is the owner's again once they withdrew as much", async () => {
    const { w, s, buy } = await buyer(null);
    setReserve(E18 / 10n);
    const b = await buy();
    const withdraw = (amount: bigint) =>
      app.store.insertExecution({
        ...app.store.getExecution(b.id)!,
        kind: "withdraw",
        status: "confirmed",
        strategyId: null,
        assetIn: NATIVE,
        assetOut: null,
        amountIn: amount.toString(),
        toAddress: COLD,
        params: {},
      });
    withdraw(b.got / 4n);
    expect(boughtCoinHeld(app.store, w.id)).toBe(b.got - b.got / 4n);
    withdraw(b.got);
    expect(boughtCoinHeld(app.store, w.id)).toBe(0n);
    const free = (await fundingSources(app, app.store.getStrategy(s.id)!)).find((f) => f.asset === NATIVE)!;
    expect(BigInt(free.available)).toBe((await balance(w.address)) - E18 / 10n);
    const next = await buy(50); // what is bought after it is held again
    expect(boughtCoinHeld(app.store, w.id)).toBe(next.got);
  });

  it("is not eaten by fees: they are refilled while the coin beside it is below the reserve", async () => {
    const { w, s, buy } = await buyer(null);
    const b = await buy();
    app.store.updateSettings({ gasTopUp: { enabled: true, refillMultiple: 3 } });
    // The balance is above the reserve only thanks to the bought coin: half of it stands in for fees already.
    const beside = (await balance(w.address)) - b.got;
    setReserve(beside + b.got / 2n);
    const topUp = (await deposit(w.id, mUSD, usd(5_000))).find((e) => e.kind === "gas_topup");
    expect(topUp).toMatchObject({ strategyId: s.id, assetIn: mUSD, assetOut: NATIVE });
    expect((await app.executor.drive(topUp!.id)).status).toBe("confirmed");
    expect(await balance(w.address)).toBeGreaterThan(beside + (b.got * 149n) / 100n); // the reserve beside all that was bought, less the refill's own slippage
  });

  it("no longer there (moved out by its owner) is not bought back as gas", async () => {
    const { w, buy } = await buyer(null);
    await buy();
    vi.spyOn(mock(), "getBalance").mockImplementation(async (_a, asset) => (asset === NATIVE ? E18 / 50n : usd(5_000)));
    setReserve(E18 / 100n);
    expect((await deposit(w.id, mUSD, usd(5_000))).some((e) => e.kind === "gas_topup")).toBe(false);
  });
});
