import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainRegistry } from "../src/chains/registry.ts";
import type { ChainDriver, ScanResult } from "../src/chains/types.ts";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { EventBus } from "../src/db/events.ts";
import {
  ACTIVE_WINDOW_MS,
  CATCH_UP_DELAY_MS,
  CURSOR_PERSIST_MS,
  cursorLag,
  DepositMonitor,
  nextPollDelay,
  UNEXPLAINED_THROTTLE_MS,
} from "../src/engine/monitor.ts";
import type { PriceService } from "../src/engine/prices.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";

describe("nextPollDelay", () => {
  const base = { baseMs: 4000, idleMs: 20_000, behind: false, active: false, errorStreak: 0 };

  it("quiet chains use the idle rate, active ones the base rate", () => {
    expect(nextPollDelay(base)).toBe(20_000);
    expect(nextPollDelay({ ...base, active: true })).toBe(4000);
  });

  it("a chain that is behind is scanned again at once, active or not", () => {
    expect(nextPollDelay({ ...base, behind: true })).toBe(CATCH_UP_DELAY_MS);
    expect(nextPollDelay({ ...base, behind: true, active: true })).toBe(CATCH_UP_DELAY_MS);
  });

  it("errors back off exponentially up to the idle rate, even while behind", () => {
    const delays = [1, 2, 3, 4, 5, 6].map((errorStreak) => nextPollDelay({ ...base, errorStreak, active: true }));
    expect(delays).toEqual([8000, 16_000, 20_000, 20_000, 20_000, 20_000]);
    expect(nextPollDelay({ ...base, errorStreak: 1, behind: true })).toBe(8000);
  });
});

describe("cursorLag", () => {
  it("is the number of blocks between a numeric cursor and the safe height", () => {
    expect(cursorLag("90", 100n)).toBe(10n);
    expect(cursorLag("100", 100n)).toBe(0n);
    expect(cursorLag("120", 100n)).toBe(0n);
  });
  it("is zero for cursors that are not plain heights (Solana)", () => {
    expect(cursorLag('{"v":1,"height":"5","sigs":{}}', 100n)).toBe(0n);
  });
});

const WALLET = "0x1111111111111111111111111111111111111111";

interface Harness {
  store: Store;
  monitor: DepositMonitor;
  driver: {
    scanCalls: (string | null)[];
    probesSeen: (string | null | undefined)[];
    withProbe: boolean;
    safe: bigint;
    head: bigint;
    fail: boolean;
    found: ScanResult["deposits"];
    unexplained: ScanResult["unexplained"];
    delayMs: number;
    scanDeposits: ChainDriver["scanDeposits"];
    getSafeHeight: ChainDriver["getSafeHeight"];
    ticks: number;
  };
}

/** A monitor over a scripted chain: it scans `maxStep` blocks per call towards `safe` and reports `found` once. */
function harness(opts: { pollMs?: number; pollIdleMs?: number; maxStep?: bigint } = {}): Harness {
  const store = new Store(openDb(":memory:"));
  const driver: Harness["driver"] = {
    scanCalls: [],
    probesSeen: [],
    withProbe: false,
    safe: 1000n,
    head: 1000n,
    fail: false,
    found: [],
    unexplained: undefined,
    delayMs: 0,
    ticks: 0,
    async getSafeHeight() {
      driver.ticks++;
      if (driver.fail) throw new Error("rpc down");
      return driver.safe;
    },
    async scanDeposits(_wallet, fromCursor, toHeight, scanOpts) {
      driver.scanCalls.push(fromCursor);
      driver.probesSeen.push(scanOpts?.probe);
      if (driver.delayMs) await new Promise((r) => setTimeout(r, driver.delayMs));
      // A driver that keeps state with the cursor (EVM: balance and nonce at the cursor) returns it as "p<cursor>".
      const probe = (cursor: string) => (driver.withProbe ? { probe: `p${cursor}` } : {});
      if (fromCursor === null) return { deposits: [], cursor: toHeight.toString(), ...probe(toHeight.toString()) };
      const end = BigInt(fromCursor) + (opts.maxStep ?? 10_000n);
      const cursor = end < toHeight ? end : toHeight;
      const deposits = driver.found;
      const unexplained = driver.unexplained;
      driver.found = [];
      driver.unexplained = undefined;
      return { deposits, cursor: cursor.toString(), ...probe(cursor.toString()), ...(unexplained ? { unexplained } : {}) };
    },
  };
  const chains = {
    enabled: (c: string) => c === "ethereum",
    get: () => driver,
    reportOk: () => undefined,
    reportError: () => undefined,
  } as unknown as ChainRegistry;
  const prices = { valueUsd: async () => null } as unknown as PriceService;
  const catalog = { decimals: async () => 18, symbol: async () => "TKN" } as unknown as TokenCatalog;
  const monitor = new DepositMonitor({
    store,
    chains,
    bus: new EventBus(store),
    prices,
    catalog,
    pollMs: opts.pollMs ?? 1000,
    pollIdleMs: opts.pollIdleMs ?? 8000,
  });
  store.insertWallet({ id: "w1", chain: "ethereum", address: WALLET, label: "ETH", role: "deposit", secret: null });
  return { store, monitor, driver };
}

const deposit = (hash: string, height = 950n) => ({
  txHash: hash,
  logIndex: 0,
  asset: "native",
  amount: 10n ** 18n,
  from: "0x2222222222222222222222222222222222222222",
  height,
  timestamp: Date.now(),
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("scan position persistence", () => {
  it("writes the first position at once, then at most once per CURSOR_PERSIST_MS", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { store, monitor, driver } = harness({ maxStep: 1n });
    driver.safe = 1000n;
    const write = vi.spyOn(store, "setCursor");

    await monitor.tick("ethereum"); // no cursor yet: baseline at the safe height, stored immediately
    expect(store.getCursor("w1")).toBe("1000");
    driver.safe = 1010n;
    await monitor.tick("ethereum");
    await monitor.tick("ethereum");
    await monitor.tick("ethereum");
    expect(write).toHaveBeenCalledTimes(1);
    expect(store.getCursor("w1")).toBe("1000");
    // The scan continues from the in-memory position, not from the stale stored one.
    expect(driver.scanCalls).toEqual([null, "1000", "1001", "1002"]);

    vi.setSystemTime(Date.now() + CURSOR_PERSIST_MS + 1);
    await monitor.tick("ethereum");
    expect(write).toHaveBeenCalledTimes(2);
    expect(store.getCursor("w1")).toBe("1004");
  });

  it("persists the position together with a found deposit, and a rescan from an older position cannot duplicate it", async () => {
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum"); // baseline
    driver.safe = 1100n;
    driver.found = [deposit("0xaaa")];
    await monitor.tick("ethereum");
    expect(store.getCursor("w1")).toBe("1100");
    expect(store.listDeposits({ limit: 10, offset: 0 }).total).toBe(1);

    // Simulates a restart that lost the in-memory position: an older stored cursor makes the same deposit show up again.
    store.setCursor("w1", "1000");
    driver.found = [deposit("0xaaa")];
    await monitor.tick("ethereum");
    expect(store.listDeposits({ limit: 10, offset: 0 }).total).toBe(1);
  });

  it("flushCursors writes the in-memory position, and a position the database moved away from is not overwritten", async () => {
    const { store, monitor, driver } = harness({ maxStep: 5n });
    await monitor.tick("ethereum");
    driver.safe = 1010n;
    await monitor.tick("ethereum");
    expect(store.getCursor("w1")).toBe("1000");
    monitor.flushCursors();
    expect(store.getCursor("w1")).toBe("1005");

    await monitor.tick("ethereum"); // 1005 -> 1010, in memory only
    store.setCursor("w1", "42"); // reset by something else
    monitor.flushCursors();
    expect(store.getCursor("w1")).toBe("42");
  });

  it("drain waits for a scan in progress and then stores its position", async () => {
    const { store, monitor, driver } = harness({ maxStep: 5n });
    await monitor.tick("ethereum");
    driver.safe = 1010n;
    driver.delayMs = 30;
    const running = monitor.tick("ethereum");
    await monitor.drain(2000);
    await running;
    expect(store.getCursor("w1")).toBe("1005");
  });

  it("drain gives up after the timeout instead of hanging on a stuck scan", async () => {
    const { monitor, driver } = harness();
    await monitor.tick("ethereum");
    driver.safe = 1010n;
    driver.delayMs = 500;
    void monitor.tick("ethereum");
    const started = Date.now();
    await monitor.drain(50);
    expect(Date.now() - started).toBeLessThan(400);
  });
});

describe("scans that wait for the own endpoint's quota", () => {
  const PAUSE = 5 * 60_000;
  const start = async () => {
    vi.useFakeTimers();
    const h = harness();
    const pausing = Object.assign(h.driver, { scanPauseMs: () => PAUSE });
    h.monitor.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.driver.scanCalls).toHaveLength(1);
    return { ...h, pausing };
  };

  it("wake-ups never push the next scan back", async () => {
    const { monitor, driver } = await start();
    for (let at = 0; at < 2 * PAUSE + 10_000; at += 3_000) {
      monitor.boost("ethereum");
      await vi.advanceTimersByTimeAsync(3_000);
    }
    monitor.stop();
    expect(driver.scanCalls).toHaveLength(3);
  });

  it("a wallet just added is scanned at once: its first scan fixes the point deposits count from", async () => {
    const { store, monitor, driver } = await start();
    store.insertWallet({ id: "w2", chain: "ethereum", address: `0x${"3".repeat(40)}`, label: "New", role: "deposit", secret: null });
    await vi.advanceTimersByTimeAsync(5_000);
    monitor.stop();
    expect(driver.scanCalls.filter((c) => c === null)).toHaveLength(2);
  });
});

describe("driver probe", () => {
  it("is handed back with the cursor it was returned with, and stored with that cursor", async () => {
    const { store, monitor, driver } = harness({ maxStep: 5n });
    driver.withProbe = true;
    await monitor.tick("ethereum");
    expect(store.getKv("probe:w1")).toBe("p1000");
    driver.safe = 1010n;
    await monitor.tick("ethereum"); // 1000 -> 1005, held in memory
    await monitor.tick("ethereum"); // 1005 -> 1010
    expect(driver.probesSeen).toEqual([undefined, "p1000", "p1005"].map((p) => p ?? null));
    expect(store.getKv("probe:w1")).toBe("p1000");
    monitor.flushCursors();
    expect(store.getCursor("w1")).toBe("1010");
    expect(store.getKv("probe:w1")).toBe("p1010");
  });

  it("survives a restart together with the cursor", async () => {
    const first = harness();
    first.driver.withProbe = true;
    await first.monitor.tick("ethereum");
    first.driver.safe = 1100n;
    first.driver.found = [deposit("0xccc", 1050n)];
    await first.monitor.tick("ethereum"); // a deposit: cursor and probe are written at once
    expect(first.store.getCursor("w1")).toBe("1100");

    const chains = { enabled: () => true, get: () => first.driver, reportOk: () => undefined, reportError: () => undefined } as unknown as ChainRegistry;
    const restarted = new DepositMonitor({
      store: first.store,
      chains,
      bus: new EventBus(first.store),
      prices: { valueUsd: async () => null } as unknown as PriceService,
      catalog: { decimals: async () => 18, symbol: async () => "TKN" } as unknown as TokenCatalog,
      pollMs: 1000,
    });
    first.driver.safe = 1200n;
    await restarted.tick("ethereum");
    expect(first.driver.scanCalls.at(-1)).toBe("1100");
    expect(first.driver.probesSeen.at(-1)).toBe("p1100");
  });

  it("is dropped when the driver stops returning one, and never written for drivers that have none", async () => {
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum");
    expect(store.db.prepare("SELECT COUNT(*) c FROM settings WHERE key LIKE 'probe:%'").get()).toEqual({ c: 0 });
    driver.withProbe = true;
    store.setCursor("w1", "900");
    await monitor.tick("ethereum");
    monitor.flushCursors();
    expect(store.getKv("probe:w1")).toBe("p1000");
    driver.withProbe = false;
    store.setCursor("w1", "900");
    await monitor.tick("ethereum");
    monitor.flushCursors();
    expect(store.getKv("probe:w1")).toBeNull();
  });
});

describe("sync status", () => {
  it("reports starting, catching up with the blocks left, then caught up", async () => {
    const { monitor, driver } = harness({ maxStep: 300n });
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")?.state).toBe("starting");
    await monitor.tick("ethereum"); // baseline
    driver.safe = 1900n;
    const first = await monitor.tick("ethereum");
    expect(first).toEqual({ ok: true, behind: true });
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")).toMatchObject({ state: "catching_up", lag: "600" });
    await monitor.tick("ethereum");
    await monitor.tick("ethereum");
    const last = await monitor.tick("ethereum");
    expect(last).toEqual({ ok: true, behind: false });
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")).toMatchObject({ state: "caught_up", lag: "0" });
  });

  it("reports an error state while the chain's RPC fails, and recovers", async () => {
    const { monitor, driver } = harness();
    driver.fail = true;
    expect(await monitor.tick("ethereum")).toEqual({ ok: false, behind: false });
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")).toMatchObject({ state: "error", error: "rpc down" });
    driver.fail = false;
    await monitor.tick("ethereum");
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")?.state).toBe("caught_up");
  });

  it("scans on after a database error at its first look", async () => {
    const { monitor, driver, store } = harness();
    const prepare = store.db.prepare.bind(store.db);
    const broken = vi.spyOn(store.db, "prepare").mockImplementation((sql) => {
      if (sql.includes("FROM deposits WHERE status = 'pending'")) throw new Error("database is locked");
      return prepare(sql);
    });
    await expect(monitor.tick("ethereum")).rejects.toThrow("database is locked");
    broken.mockRestore();
    await monitor.tick("ethereum");
    expect(driver.scanCalls).toHaveLength(1);
  });

  it("a chain without deposit wallets needs nothing", () => {
    const { store, monitor } = harness();
    store.removeWallet("w1");
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")?.state).toBe("no_wallets");
  });
});

it("a scan still running when its wallet is removed stores nothing: neither a deposit nor a position", async () => {
  const { store, monitor, driver } = harness();
  await monitor.tick("ethereum"); // baseline at 1000
  driver.safe = 1010n;
  driver.found = [deposit("0xlate", 1005n)];
  driver.delayMs = 500;
  const scan = monitor.tick("ethereum");
  await vi.waitFor(() => expect(driver.scanCalls).toHaveLength(2));
  expect(store.listDeposits({ limit: 1, offset: 0 }).total).toBe(0);
  store.removeWallet("w1");
  await scan;
  expect(store.listDeposits({ limit: 1, offset: 0 }).total).toBe(0);
  expect(store.getCursor("w1")).toBeNull();
});

describe("polling loop", () => {
  const ticksIn = async (driver: Harness["driver"], ms: number) => {
    const before = driver.ticks;
    await vi.advanceTimersByTimeAsync(ms);
    return driver.ticks - before;
  };

  it("scans back to back while behind, so a long downtime is caught up in seconds, not poll intervals", async () => {
    vi.useFakeTimers();
    const { monitor, driver } = harness({ pollMs: 4000, pollIdleMs: 20_000, maxStep: 100n });
    await monitor.tick("ethereum"); // baseline at 1000
    driver.safe = 2000n; // 10 scans of 100 blocks away
    monitor.start();
    await vi.advanceTimersByTimeAsync(CATCH_UP_DELAY_MS * 12);
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")?.state).toBe("caught_up");
    monitor.stop();
  });

  it("slows to the idle rate after the active window and speeds up again once a deposit is found", async () => {
    vi.useFakeTimers();
    const { monitor, driver } = harness({ pollMs: 1000, pollIdleMs: 8000 });
    await monitor.tick("ethereum");
    monitor.start();
    expect(await ticksIn(driver, 10_000)).toBeGreaterThanOrEqual(9); // fast right after start
    await vi.advanceTimersByTimeAsync(ACTIVE_WINDOW_MS);
    const idle = await ticksIn(driver, 40_000);
    expect(idle).toBeGreaterThanOrEqual(4);
    expect(idle).toBeLessThanOrEqual(6);

    driver.safe = 1050n;
    driver.found = [deposit("0xbbb", 1040n)];
    await vi.advanceTimersByTimeAsync(8000); // the next idle tick finds it
    expect(monitor.syncStatus()).toBeDefined();
    expect(await ticksIn(driver, 5000)).toBeGreaterThanOrEqual(4); // and the chain is polled fast again
    monitor.stop();
  });

  it("stays at the base rate while a trade on the chain is still open", async () => {
    vi.useFakeTimers();
    const { store, monitor, driver } = harness({ pollMs: 1000, pollIdleMs: 8000 });
    await monitor.tick("ethereum");
    store.db
      .prepare(
        "INSERT INTO executions (id, kind, mode, status, chain, wallet_id, asset_in, amount_in, created_at, updated_at) VALUES ('x', 'auto_buy', 'live', 'submitted', 'ethereum', 'w1', 'native', '1', ?, ?)",
      )
      .run(new Date().toISOString(), new Date().toISOString());
    monitor.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_WINDOW_MS + 1000);
    expect(await ticksIn(driver, 10_000)).toBeGreaterThanOrEqual(9);
    monitor.stop();
  });

  it("backs off while the RPC fails instead of retrying every poll", async () => {
    vi.useFakeTimers();
    const { monitor, driver } = harness({ pollMs: 1000, pollIdleMs: 20_000 });
    driver.fail = true;
    monitor.start();
    // Waits after each failure: 2 s, 4 s, 8 s, 16 s -> only five tries in the first minute.
    expect(await ticksIn(driver, 60_000)).toBeLessThanOrEqual(6);
    driver.fail = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(monitor.syncStatus().find((c) => c.chain === "ethereum")?.state).toBe("caught_up");
    monitor.stop();
  });

  it("gives a wallet added while the chain is idle its first scan within seconds", async () => {
    vi.useFakeTimers();
    const { store, monitor, driver } = harness({ pollMs: 1000, pollIdleMs: 60_000 });
    store.removeWallet("w1");
    monitor.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_WINDOW_MS + 5000); // idle: next tick is a minute away
    store.insertWallet({ id: "w1", chain: "ethereum", address: WALLET, label: "new", role: "deposit", secret: null });
    await vi.advanceTimersByTimeAsync(4000);
    expect(driver.scanCalls).toEqual([null]);
    expect(store.getCursor("w1")).toBe("1000");
    monitor.stop();
  });

  it("stop() ends the loop for good", async () => {
    vi.useFakeTimers();
    const { monitor, driver } = harness({ pollMs: 1000 });
    monitor.start();
    await vi.advanceTimersByTimeAsync(3000);
    monitor.stop();
    const stopped = driver.ticks;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(driver.ticks).toBe(stopped);
  });
});

describe("coin that arrived without a visible transfer", () => {
  const warnings = (store: Store) => store.listEvents({ type: "monitor.unexplained", limit: 10 });

  it("warns the owner with the amount, wallet and height, and credits nothing", async () => {
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum"); // baseline
    driver.safe = 1100n;
    driver.unexplained = { amount: 15n * 10n ** 17n, height: 1100n };
    await monitor.tick("ethereum");

    const [event] = warnings(store);
    expect(event).toMatchObject({ level: "warn", type: "monitor.unexplained" });
    expect(event!.message).toBe(
      "1.5 ETH arrived on ETH without a visible transfer (likely an internal transfer). It was not invested automatically — use 'Use wallet balance' to invest it.",
    );
    expect(event!.data).toEqual({ walletId: "w1", chain: "ethereum", amount: (15n * 10n ** 17n).toString(), height: "1100" });
    expect(store.listDeposits({ limit: 10, offset: 0 }).total).toBe(0);
  });

  it("is also reported while the scan position is only held in memory", async () => {
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum");
    driver.safe = 1010n;
    await monitor.tick("ethereum"); // quiet: position kept in memory, not written
    driver.safe = 1020n;
    driver.unexplained = { amount: 3n, height: 1020n };
    await monitor.tick("ethereum");
    expect(warnings(store)).toHaveLength(1);
  });

  it("is throttled per wallet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum");
    const arrive = async (safe: bigint) => {
      driver.safe = safe;
      driver.unexplained = { amount: 1n, height: safe };
      await monitor.tick("ethereum");
    };
    await arrive(1010n);
    await arrive(1020n);
    expect(warnings(store)).toHaveLength(1);
    vi.setSystemTime(Date.now() + UNEXPLAINED_THROTTLE_MS + 1);
    await arrive(1030n);
    expect(warnings(store)).toHaveLength(2);
  });
});

describe("blocks nobody could check", () => {
  it("are told with the wallet and the range, and the position past them is written at once", async () => {
    const { store, monitor, driver } = harness();
    await monitor.tick("ethereum"); // the first scan fixes the position
    const cursor = store.getCursor("w1");
    driver.safe = 2_000n;
    driver.scanDeposits = async () => ({ deposits: [], cursor: "2000", unchecked: { from: 1_001n, to: 1_900n } });
    await monitor.tick("ethereum");
    expect(store.getCursor("w1")).not.toBe(cursor); // not only in memory: after a restart it would be said again
    const [event, ...more] = store.listEvents({ type: "monitor.unchecked", limit: 5 });
    expect(more).toEqual([]);
    expect(event).toMatchObject({ level: "warn", data: { walletId: "w1", address: WALLET, from: "1001", to: "1900" } });
    expect(event!.message).toMatch(/ETH .*blocks 1001 to 1900 were not checked/);
  });
});
