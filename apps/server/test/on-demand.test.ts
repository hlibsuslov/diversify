import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { IDLE_SETTLE_MS } from "../src/engine/readiness.ts";

let dir: string;
let app: App | null = null;
let server: FastifyInstance | null = null;

async function boot(env: Record<string, string> = {}) {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", ...env }));
  server = await buildServer(app);
  return { app, server };
}

const ready = async () => {
  const res = await server!.inject({ method: "GET", url: "/api/ready" });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> & { chains: { chain: string; state: string }[] } };
};

function addMockWallet(a: App) {
  return a.store.insertWallet({
    id: "w1",
    chain: "mock",
    address: "0x00000000000000000000000000000000000000f1",
    label: "Deposits",
    role: "deposit",
    secret: null,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-od-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await server?.close();
  app?.stop();
  app = null;
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

describe("config", () => {
  it("defaults keep the always-on behaviour and add idle polling, retention and a shutdown grace period", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({
      mode: "always",
      pollMs: 4000,
      pollIdleMs: 20_000,
      exitWhenIdleSec: 0,
      shutdownGraceSec: 20,
      eventRetentionDays: 30,
      eventMaxRows: 50_000,
    });
  });

  it("reads the on-demand settings", () => {
    const c = loadConfig({
      DIVERSIFY_MODE: "on_demand",
      DIVERSIFY_EXIT_WHEN_IDLE_SEC: "30",
      DIVERSIFY_POLL_IDLE_MS: "60000",
      DIVERSIFY_EVENT_RETENTION_DAYS: "7",
      DIVERSIFY_EVENT_MAX_ROWS: "2000",
    });
    expect(c).toMatchObject({ mode: "on_demand", exitWhenIdleSec: 30, pollIdleMs: 60_000, eventRetentionDays: 7, eventMaxRows: 2000 });
  });

  it("the idle poll interval can never be faster than the base one", () => {
    expect(loadConfig({ DIVERSIFY_POLL_MS: "10000", DIVERSIFY_POLL_IDLE_MS: "5000" }).pollIdleMs).toBe(10_000);
  });

  it("rejects an unknown mode", () => {
    expect(() => loadConfig({ DIVERSIFY_MODE: "sometimes" })).toThrow();
  });
});

describe("/api/ready", () => {
  it("is public (no sign-in) and 503 until the engine has started", async () => {
    await boot();
    const res = await ready();
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ ready: false, idle: false, mode: "always" });
  });

  it("is 200 once every chain with a deposit wallet has been scanned to its safe height", async () => {
    const { app } = await boot();
    addMockWallet(app);
    app.readiness.markStarted();
    expect((await ready()).status).toBe(503);
    expect((await ready()).body.chains).toEqual([{ chain: "mock", state: "starting", lag: "0" }]);

    await app.monitor.tick("mock");
    const res = await ready();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ready: true, activeExecutions: 0 });
    expect(res.body.chains).toEqual([{ chain: "mock", state: "caught_up", lag: "0" }]);
  });

  it("never exposes error texts: RPC URLs may carry API keys", async () => {
    const { app } = await boot();
    addMockWallet(app);
    app.readiness.markStarted();
    vi.spyOn(app.chains.mock, "getSafeHeight").mockRejectedValue(new Error("HTTP request failed. URL: https://rpc.example/v2/SECRET-KEY"));
    await app.monitor.tick("mock");
    const res = await server!.inject({ method: "GET", url: "/api/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain("SECRET-KEY");
    expect(res.json().chains[0].state).toBe("error");
  });

  it("idle needs a quiet engine for a while: an unfinished trade resets it", async () => {
    vi.useFakeTimers();
    const { app } = await boot();
    app.readiness.markStarted();
    expect(app.readiness.report()).toMatchObject({ ready: true, idle: false });
    await vi.advanceTimersByTimeAsync(IDLE_SETTLE_MS + 1000);
    expect(app.readiness.report()).toMatchObject({ idle: true, activeExecutions: 0 });

    addMockWallet(app);
    await app.monitor.tick("mock"); // a wallet that was never scanned would make the engine "not ready"
    app.store.db
      .prepare(
        "INSERT INTO executions (id, kind, mode, status, chain, wallet_id, asset_in, amount_in, created_at, updated_at) VALUES ('x', 'auto_buy', 'paper', 'pending', 'mock', 'w1', 'native', '1', ?, ?)",
      )
      .run(new Date().toISOString(), new Date().toISOString());
    expect(app.readiness.report()).toMatchObject({ idle: false, idleForSec: 0, activeExecutions: 1 });
    app.store.db.prepare("UPDATE executions SET status = 'confirmed'").run();
    expect(app.readiness.report().idle).toBe(false); // the quiet period starts over
    await vi.advanceTimersByTimeAsync(IDLE_SETTLE_MS + 1000);
    expect(app.readiness.report().idle).toBe(true);
  });
});

describe("start-up work in on-demand mode", () => {
  const stubFetch = () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("an always-on engine starts the token downloads at once", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    const { app } = await boot({ DIVERSIFY_AUTH: "none" });
    await app.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchMock).toHaveBeenCalled();
    await app.drain(50);
  });

  it("an on-demand engine catches up first and only then downloads token lists", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    const { app } = await boot({ DIVERSIFY_AUTH: "none", DIVERSIFY_MODE: "on_demand" });
    await app.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500); // the readiness watcher runs every second and finds the engine ready
    expect(fetchMock).toHaveBeenCalled();
    expect(app.store.listEvents({ type: "engine.ready", limit: 5 })).toHaveLength(1);
    await app.drain(50);
  });

  it("an on-demand engine that never catches up (RPC down) still syncs the tokens after a while", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    const { app } = await boot({ DIVERSIFY_AUTH: "none", DIVERSIFY_MODE: "on_demand" });
    addMockWallet(app);
    vi.spyOn(app.chains.mock, "getSafeHeight").mockRejectedValue(new Error("down"));
    await app.start();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(fetchMock).toHaveBeenCalled();
    await app.drain(50);
  });
});

describe("shutdown", () => {
  it("drain stops every loop for good and waits for work in progress", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    const { app } = await boot({ DIVERSIFY_AUTH: "none" });
    const executorLook = vi.spyOn(app.store, "dueExecutions");
    const schedulerTick = vi.spyOn(app.scheduler, "tick");
    await app.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(executorLook).toHaveBeenCalled();
    await app.drain(50);
    const before = [executorLook.mock.calls.length, schedulerTick.mock.calls.length];
    await vi.advanceTimersByTimeAsync(120_000);
    expect([executorLook.mock.calls.length, schedulerTick.mock.calls.length]).toEqual(before);
  });

  it("the executor waits for a step in progress and gives up at the timeout", async () => {
    vi.useRealTimers();
    const { app } = await boot({ DIVERSIFY_AUTH: "none" });
    const busy = (app.executor as unknown as { busy: Map<string, number> }).busy;
    busy.set("wallet-1", Date.now());
    setTimeout(() => busy.delete("wallet-1"), 120);
    let t = Date.now();
    await app.executor.drain(2000);
    expect(Date.now() - t).toBeGreaterThanOrEqual(100);
    expect(Date.now() - t).toBeLessThan(1000);

    busy.set("wallet-2", Date.now());
    t = Date.now();
    await app.executor.drain(150);
    expect(Date.now() - t).toBeGreaterThanOrEqual(140);
    busy.clear();
  });

  it("stop writes held scan positions, folds the WAL into the database file and may be called twice", async () => {
    const { app } = await boot({ DIVERSIFY_AUTH: "none" });
    addMockWallet(app);
    await app.monitor.tick("mock"); // baseline: stored
    await new Promise((resolve) => setTimeout(resolve, 5)); // the simulator's heights are milliseconds
    await app.monitor.tick("mock"); // moved on, held in memory only
    const first = app.store.getCursor("w1");
    app.stop();
    app.stop();
    const wal = join(dir, "diversify.sqlite-wal");
    expect(!existsSync(wal) || statSync(wal).size === 0).toBe(true);

    const reopened = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    try {
      expect(Number(reopened.store.getCursor("w1"))).toBeGreaterThan(Number(first));
    } finally {
      reopened.stop();
    }
  });
});
