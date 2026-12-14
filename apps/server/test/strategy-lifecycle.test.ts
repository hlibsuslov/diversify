import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, NATIVE, type Execution, type Strategy, type StrategyClosePreview, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";

// Closing a strategy: unsigned buys cancelled, the pot released or transferred on the same wallet, buys already sent left to
// settle, then archived. Nothing sold, nothing sent anywhere, no history deleted, and the books balance throughout.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(n) * 10n ** 6n;
/** Weekly on a weekday hours away: the pot waits instead of being spent at once. */
const weekly = { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 3 } };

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
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function strategy(walletId: string, name: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `${name} basket`, chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name,
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function deposit(walletId: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  expect((await call("POST", "/api/deposits/simulate", { walletId, asset: mUSD, amount: amount.toString() })).status).toBe(200);
  await app.scheduler.tick();
  return app.store.listExecutions({ limit: 500, offset: 0 }).items.filter((e) => !before.has(e.id));
}

const pot = (id: string) => app.store.openCredits(id).reduce((sum, c) => sum + BigInt(c.amount), 0n);
const close = (id: string, body: unknown) => call<{ strategy: Strategy; cancelled: number; moved: number }>("POST", `/api/strategies/${id}/close`, body);

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z")); // a Monday: the weekly spend is two days away
  dir = mkdtempSync(join(tmpdir(), "diversify-lifecycle-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("closing a strategy", () => {
  it("releases the pot to the wallet, archives the strategy and keeps its history; the books balance", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "Savings", weekly);
    await deposit(w.id, usd(10));
    expect(pot(s.id)).toBe(usd(10));

    const preview = (await call<StrategyClosePreview>("GET", `/api/strategies/${s.id}/close-preview`)).body;
    expect(preview).toMatchObject({ closable: true, lifecycle: "active", cancellable: [], unsettled: [], transferTargets: [] });
    expect(preview.pot).toEqual([{ asset: mUSD, symbol: "mUSD", amount: usd(10).toString(), simulated: false }]);

    expect((await close(s.id, { pot: { action: "release" }, confirm: "yes" })).status).toBe(400); // typed confirmation
    const res = await close(s.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.strategy).toMatchObject({ lifecycle: "archived", enabled: false, closedAt: expect.any(String) });
    expect(pot(s.id)).toBe(0n);

    const books = reconcileStrategy(app.store, s.id)!;
    expect(books.balanced).toBe(true);
    expect(books.assets.find((a) => a.asset === mUSD)).toMatchObject({ deposited: usd(10).toString(), released: usd(10).toString(), unexplained: "0" });
    // History is kept: the strategy can't be deleted, and isn't.
    expect((await call("DELETE", `/api/strategies/${s.id}`)).status).toBe(409);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id)).toEqual({ n: 1 });
  });

  it("transfers the pot to another open strategy on the same wallet, never to another wallet", async () => {
    const w = await setupWallet();
    const other = await setupWallet("Other");
    const s = await strategy(w.id, "Old", weekly);
    const target = await strategy(w.id, "New", { ...weekly, enabled: false });
    const elsewhere = await strategy(other.id, "Elsewhere", weekly);
    await deposit(w.id, usd(10));
    expect(pot(s.id)).toBe(usd(10));

    const preview = (await call<StrategyClosePreview>("GET", `/api/strategies/${s.id}/close-preview`)).body;
    expect(preview.transferTargets).toEqual([{ strategyId: target.id, name: "New" }]);
    const wrong = await close(s.id, { pot: { action: "transfer", strategyId: elsewhere.id }, confirm: CLOSE_CONFIRMATION });
    expect(wrong.status).toBe(409);
    expect(wrong.body).toMatchObject({ error: "bad_transfer_target" });

    expect((await close(s.id, { pot: { action: "transfer", strategyId: target.id }, confirm: CLOSE_CONFIRMATION })).status).toBe(200);
    expect(pot(s.id)).toBe(0n);
    expect(pot(target.id)).toBe(usd(10));
    expect(app.store.openCredits(target.id)[0]).toMatchObject({ reservedFor: null });

    const from = reconcileStrategy(app.store, s.id)!;
    const to = reconcileStrategy(app.store, target.id)!;
    expect(from.balanced && to.balanced).toBe(true);
    expect(from.assets[0]).toMatchObject({ transferredOut: usd(10).toString() });
    expect(to.assets[0]).toMatchObject({ deposited: "0", transferredIn: usd(10).toString(), available: usd(10).toString() });
  });

  it("cancels buys not signed yet (their money first back in the pot), lets sent ones settle, then archives", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "Busy");
    const [a] = await deposit(w.id, usd(10));
    const [b] = await deposit(w.id, usd(5));
    await app.executor.drive(a!.id, 1);
    expect(app.store.getExecution(a!.id)!.status).toBe("submitted");
    expect(app.store.getExecution(b!.id)!.status).toBe("pending");

    const preview = (await call<StrategyClosePreview>("GET", `/api/strategies/${s.id}/close-preview`)).body;
    expect(preview.cancellable.map((l) => l.executionId)).toEqual([b!.id]);
    expect(preview.unsettled.map((l) => l.executionId)).toEqual([a!.id]);

    const res = await close(s.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    expect(res.body).toMatchObject({ cancelled: 1, strategy: { lifecycle: "settlement_pending" } });
    expect(app.store.getExecution(b!.id)!.status).toBe("cancelled");

    // The sent buy confirms; the next tick archives.
    await app.executor.drive(a!.id, 5);
    expect(app.store.getExecution(a!.id)!.status).toBe("confirmed");
    await app.scheduler.tick();
    expect((await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.lifecycle).toBe("archived");
    const books = reconcileStrategy(app.store, s.id)!;
    expect(books.balanced).toBe(true);
    expect(books.assets.find((x) => x.asset === mUSD)).toMatchObject({ released: usd(5).toString() });
  });

  it("a closed strategy takes no deposits and can't be turned on, edited, run or closed again", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "Done", weekly);
    expect((await close(s.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION })).status).toBe(200);
    await deposit(w.id, usd(10));
    expect(pot(s.id)).toBe(0n);
    expect((await call("PATCH", `/api/strategies/${s.id}`, { enabled: true })).body).toMatchObject({ error: "strategy_closed" });
    expect((await call("POST", `/api/strategies/${s.id}/run-now`)).body).toMatchObject({ error: "strategy_closed" });
    const { id: _id, lifecycle: _l, closedAt: _c, state: _s, chain: _ch, createdAt: _ca, updatedAt: _u, rebalance: _r, ...input } = s;
    expect((await call("PUT", `/api/strategies/${s.id}`, input)).body).toMatchObject({ error: "strategy_closed" });
    expect((await call("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: "1000000" })).body).toMatchObject({ error: "strategy_closed" });
    expect((await close(s.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION })).body).toMatchObject({ error: "already_closed" });
  });

  it("a draft strategy (nothing ever moved) may still be deleted; one turned off with an empty pot may be archived", async () => {
    const w = await setupWallet();
    const draft = await strategy(w.id, "Draft", { ...weekly, enabled: false });
    expect((await call<Strategy>("GET", `/api/strategies/${draft.id}`)).body.lifecycle).toBe("draft");
    expect((await call("DELETE", `/api/strategies/${draft.id}`)).status).toBe(200);

    const idle = await strategy(w.id, "Idle", { ...weekly, enabled: false });
    expect((await call<Strategy>("POST", `/api/strategies/${idle.id}/archive`)).body).toMatchObject({ lifecycle: "archived" });
    const busy = await strategy(w.id, "Busy", weekly);
    await deposit(w.id, usd(3));
    expect((await call("POST", `/api/strategies/${busy.id}/archive`)).body).toMatchObject({ error: "strategy_active" });
  });

  it("archive refuses a pot or buys in flight; a closed strategy's preview says it is closed", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "Paused with money", weekly);
    await deposit(w.id, usd(4));
    expect((await call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    expect((await call("POST", `/api/strategies/${s.id}/archive`)).body).toMatchObject({ error: "pot_not_empty" });

    const busy = await strategy(w.id, "Sending");
    const [leg] = await deposit(w.id, usd(10));
    await app.executor.drive(leg!.id, 1);
    expect((await call("PATCH", `/api/strategies/${busy.id}`, { enabled: false })).status).toBe(200);
    expect((await call("POST", `/api/strategies/${busy.id}/archive`)).body).toMatchObject({ error: "unsettled_buys" });

    expect((await close(s.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION })).status).toBe(200);
    const preview = (await call<StrategyClosePreview>("GET", `/api/strategies/${s.id}/close-preview`)).body;
    expect(preview).toMatchObject({ closable: false, lifecycle: "archived", blockers: [{ code: "already_closed" }] });
  });

  it("what a settling buy returns follows the choice; if the target closed meanwhile it is released instead", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "Old");
    const target = await strategy(w.id, "New", { ...weekly, enabled: false });
    const [leg] = await deposit(w.id, usd(10));
    await app.executor.drive(leg!.id, 1);
    expect((await close(s.id, { pot: { action: "transfer", strategyId: target.id }, confirm: CLOSE_CONFIRMATION })).body).toMatchObject({
      strategy: { lifecycle: "settlement_pending" },
    });
    expect((await close(target.id, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION })).status).toBe(200);
    // The sent buy fails on chain: its money comes back to the closed strategy, and with the target closed it is released.
    vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "failed", error: "reverted" } as never);
    await app.executor.drive(leg!.id, 5);
    await app.scheduler.tick();
    expect((await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.lifecycle).toBe("archived");
    expect(pot(s.id) + pot(target.id)).toBe(0n);
    const books = reconcileStrategy(app.store, s.id)!;
    expect(books.balanced).toBe(true);
  });
});
