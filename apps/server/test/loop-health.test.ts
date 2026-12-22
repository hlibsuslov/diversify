import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BooksReport, NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { onUnhandledRejection } from "../src/engine/loop.ts";

/** One part of a loop that fails or never returns: the loop goes on, and so do the other wallets. Two wallets, a strategy on each. */

const E18 = 10n ** 18n;
const TOKEN = `0x${"a".repeat(40)}`;
const MINUTE = 60_000;
const never = () => new Promise<never>(() => undefined);

let dir: string;
let app: App;
let server: FastifyInstance;
let wallets: Wallet[];
let strategies: Strategy[];

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-loops-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_LOG_LEVEL: "error" }));
  server = await buildServer(app);
  await post("/api/vault/init", { password: "correct horse battery staple" });
  registerMockToken({ address: TOKEN, symbol: "T", name: "Token", decimals: 18, priceUsd: 10 });
  const basket = await post<{ id: string }>("/api/baskets", { name: "One", chain: "mock", items: [{ token: TOKEN, weightBps: 10_000 }] });
  wallets = [];
  strategies = [];
  for (const label of ["A", "B"]) {
    const w = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label });
    wallets.push(w);
    strategies.push(
      await post<Strategy>("/api/strategies", {
        name: label,
        enabled: true,
        walletId: w.id,
        percentBps: 10_000,
        triggerAssets: [NATIVE],
        allocation: { mode: "basket", basketId: basket.id },
        schedule: { mode: "per_deposit" },
      }),
    );
  }
  await app.monitor.tick("mock");
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(async () => {
  app.monitor.stop();
  app.scheduler.stop();
  app.executor.stop();
  app.laneFunder.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const loopOf = async (name: string) => {
  const res = await server.inject({ method: "GET", url: "/api/diagnostics/books" });
  return BooksReport.parse(res.json()).loops!.find((l) => l.loop === name)!;
};
const errors = (type: string) => app.store.db.prepare("SELECT message FROM events WHERE type = ?").all(type) as { message: string }[];

describe("a step that never returns", () => {
  it("in the scheduler: the other strategy goes on, and the hanging one is not started twice", async () => {
    const run = vi.spyOn(app.scheduler, "run").mockImplementation((s) => (s.id === strategies[0]!.id ? never() : Promise.resolve([])));
    app.scheduler.start();
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    const of = (i: number) => run.mock.calls.filter(([s]) => s.id === strategies[i]!.id).length;
    expect(of(0)).toBe(1);
    expect(of(1)).toBeGreaterThan(20);
    const health = await loopOf("scheduler");
    expect(health.lastTickAgeSec).toBeLessThanOrEqual(5);
    expect(health.oldestStepSec).toBeGreaterThanOrEqual(7 * 60);
  });

  it("in a deposit scan: the other wallet's deposit is found, and the chain says that it is not well", async () => {
    const scan = app.chains.mock.scanDeposits.bind(app.chains.mock);
    const calls = vi
      .spyOn(app.chains.mock, "scanDeposits")
      .mockImplementation((address, ...rest) => (address === wallets[0]!.address ? never() : scan(address, ...rest)));
    app.monitor.start();
    app.chains.mock.injectDeposit(wallets[1]!.address, NATIVE, E18);
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(app.store.listDeposits({ limit: 10, offset: 0 }).items.map((d) => d.walletId)).toEqual([wallets[1]!.id]);
    expect(calls.mock.calls.filter(([a]) => a === wallets[0]!.address)).toHaveLength(1);
    expect(app.monitor.syncStatus()[0]).toMatchObject({ state: "error" });
    expect((await loopOf("deposits:mock")).oldestStepSec).toBeGreaterThanOrEqual(7 * 60);
  });

  it("in a deposit scan: only that wallet is named, it is not started twice, and what it finds in the end is credited once and wakes the scheduler", async () => {
    const scan = app.chains.mock.scanDeposits.bind(app.chains.mock);
    let release = () => {};
    const open = new Promise<void>((resolve) => (release = resolve));
    const calls = vi.spyOn(app.chains.mock, "scanDeposits").mockImplementation(async (address, ...rest) => {
      if (address === wallets[0]!.address) await open;
      return scan(address, ...rest);
    });
    app.monitor.start();
    app.chains.mock.injectDeposit(wallets[0]!.address, NATIVE, E18);
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(calls.mock.calls.filter(([a]) => a === wallets[0]!.address)).toHaveLength(1);
    expect(app.monitor.scanHealth()).toMatchObject([{ walletId: wallets[0]!.id, error: "The scan of this wallet does not return" }]);
    expect(app.monitor.syncStatus()[0]!.error).toBeNull();
    const wake = vi.spyOn(app.scheduler, "wake");
    release();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(app.store.openCredits(strategies[0]!.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(app.monitor.scanHealth()).toMatchObject([{ error: null }]);
    expect(app.store.openCredits(strategies[0]!.id)).toHaveLength(1);
  });

  it("in the lane funder: the other strategy goes on", async () => {
    const settle = vi
      .spyOn(app.laneFunder as unknown as { settleBooks(id: string): Promise<null> }, "settleBooks")
      .mockImplementation((id) => (id === strategies[0]!.id ? never() : Promise.resolve(null)));
    app.laneFunder.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(settle.mock.calls.filter(([id]) => id === strategies[0]!.id)).toHaveLength(1);
    expect(settle.mock.calls.filter(([id]) => id === strategies[1]!.id).length).toBeGreaterThan(5);
  });

  it("in a buy: the other wallet buys at once, and the hanging wallet stays closed to a second step", async () => {
    for (const w of wallets) app.chains.mock.injectDeposit(w.address, NATIVE, E18);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const inner = app.executor as unknown as { step(e: { walletId: string }): Promise<void> };
    const step = inner.step.bind(app.executor);
    const steps = vi.spyOn(inner, "step").mockImplementation((e) => (e.walletId === wallets[0]!.id ? never() : step(e)));
    app.executor.start();
    await vi.advanceTimersByTimeAsync(20_000);
    const buys = app.store.listExecutions({ limit: 10, offset: 0 }).items.filter((e) => e.kind === "auto_buy");
    expect(buys.find((e) => e.walletId === wallets[1]!.id)?.status).toBe("confirmed");
    expect(buys.find((e) => e.walletId === wallets[0]!.id)?.status).toBe("pending");
    expect(steps.mock.calls.filter(([e]) => e.walletId === wallets[0]!.id)).toHaveLength(1);
    expect((await loopOf("executor")).oldestStepSec).toBeGreaterThanOrEqual(15);
  });
});

describe("a rejection", () => {
  it("at the top of a round is logged, and every loop goes on", async () => {
    const list = vi.spyOn(app.store, "listStrategies").mockImplementation(() => {
      throw new Error("database is locked");
    });
    const listWallets = vi.spyOn(app.store, "listWallets").mockImplementation(() => {
      throw new Error("database is locked");
    });
    const due = vi.spyOn(app.store, "dueExecutions").mockImplementation(() => {
      throw new Error("database is locked");
    });
    app.monitor.start();
    app.scheduler.start();
    app.executor.start();
    await vi.advanceTimersByTimeAsync(MINUTE);
    for (const spy of [list, listWallets, due]) spy.mockRestore();
    expect(errors("engine.loop").map((e) => e.message)).toEqual(
      expect.arrayContaining(["scheduler", "executor", "deposit_scan"].map((l) => expect.stringMatching(new RegExp(`^The ${l} stopped .*database is locked`)))),
    );
    app.chains.mock.injectDeposit(wallets[1]!.address, NATIVE, E18);
    await vi.advanceTimersByTimeAsync(MINUTE);
    const buys = app.store.listExecutions({ limit: 10, offset: 0 }).items.filter((e) => e.kind === "auto_buy");
    expect(buys.map((e) => e.status)).toEqual(["confirmed"]);
  });

  it("nobody catches is logged once a minute, also when the log's own database is gone", () => {
    const handler = onUnhandledRejection(app.bus);
    handler(new Error("disk I/O error"));
    handler(new Error("disk I/O error"));
    expect(errors("engine.unhandled")).toHaveLength(1);
    const say = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(app.bus, "logThrottled").mockImplementation(() => {
      throw new Error("The database connection is not open");
    });
    expect(() => handler("again")).not.toThrow();
    expect(say).toHaveBeenCalled();
  });
});
