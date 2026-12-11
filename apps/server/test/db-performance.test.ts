import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, openDb, type Db } from "../src/db/db.ts";
import { runMaintenance } from "../src/db/maintenance.ts";
import { Store } from "../src/db/store.ts";

const NEW_INDEXES = [
  "executions_strategy",
  "executions_unbatched",
  "executions_kind",
  "executions_acquired",
  "executions_cash",
  "credits_batch",
  "deposits_wallet",
  "events_level",
  "events_type",
];

let store: Store;
let db: Db;
let walletId: string;
let strategyId: string;
let seq = 0;

function seedBase(): void {
  walletId = "w1";
  store.insertWallet({ id: walletId, chain: "solana", address: "Wallet1111111111111111111111111111111111111", label: "w", role: "deposit", secret: null });
  strategyId = "s1";
  db.prepare("INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES (?, ?, 'solana', 's', 1, '{}', ?, ?)").run(
    strategyId,
    walletId,
    new Date().toISOString(),
    new Date().toISOString(),
  );
}

/** A trade row with a chosen creation time and status; goes through the real insert so the unique indexes apply. */
function addExecution(over: {
  kind?: "auto_buy" | "manual_buy" | "forward";
  status?: string;
  createdAt?: string;
  usd?: number;
  batchId?: string | null;
  strategy?: string | null;
  params?: object;
  assetOut?: string;
}) {
  const kind = over.kind ?? "auto_buy";
  const id = `e${++seq}`;
  const at = over.createdAt ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, batch_id, asset_in, asset_out, amount_in, actual_out, usd_value, params, created_at, updated_at)
     VALUES (?, ?, 'paper', ?, 'solana', ?, ?, ?, 'USDC', ?, '100', '90', ?, ?, ?, ?)`,
  ).run(
    id,
    kind,
    over.status ?? "confirmed",
    walletId,
    over.strategy === undefined ? strategyId : over.strategy,
    over.batchId ?? null,
    over.assetOut ?? `T${seq}`,
    over.usd ?? 1,
    JSON.stringify(over.params ?? {}),
    at,
    at,
  );
  return id;
}

/** Runs fn and returns the query plan of every statement it executed. */
function plansOf(fn: () => unknown): string[] {
  const seen: { sql: string; args: unknown[] }[] = [];
  const original = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const stmt = original(sql);
    for (const method of ["get", "all", "run"] as const) {
      const f = stmt[method].bind(stmt) as (...a: unknown[]) => unknown;
      (stmt as unknown as Record<string, unknown>)[method] = (...a: unknown[]) => (seen.push({ sql, args: a }), f(...a));
    }
    return stmt;
  }) as Db["prepare"];
  try {
    fn();
  } finally {
    db.prepare = original;
  }
  return seen.flatMap(({ sql, args }) => (original(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as { detail: string }[]).map((r) => r.detail));
}

beforeEach(() => {
  db = openDb(":memory:");
  store = new Store(db);
  seedBase();
});
afterEach(() => vi.useRealTimers());

describe("schema v6", () => {
  it("creates the new indexes on a fresh database", () => {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    for (const index of NEW_INDEXES) expect(names).toContain(index);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
  });

  it("upgrades a v5 database in place and keeps its data", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-mig-"));
    try {
      const path = join(dir, "old.sqlite");
      const first = openDb(path);
      const s = new Store(first);
      s.insertWallet({ id: "w1", chain: "solana", address: "A".repeat(44), label: "kept", role: "deposit", secret: null });
      for (const index of NEW_INDEXES) first.exec(`DROP INDEX ${index}`);
      first.exec("DROP TABLE basket_revisions"); // added by v7, after the version this test pretends to upgrade from
      first.exec("DROP INDEX executions_tx_hash"); // v8: the delivery column and its tx_hash index
      first.exec("ALTER TABLE executions DROP COLUMN delivery");
      first.exec("PRAGMA user_version = 5");
      closeDb(first);

      const upgraded = openDb(path);
      const names = (upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
      for (const index of NEW_INDEXES) expect(names).toContain(index);
      expect(new Store(upgraded).listWallets().map((w) => w.label)).toEqual(["kept"]);
      expect(upgraded.prepare("SELECT name FROM pragma_table_info('executions') WHERE name = 'delivery'").all()).toHaveLength(1);
      closeDb(upgraded);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not analyse the database: skewed statistics would make the planner scan the whole trade history", () => {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").all()).toEqual([]);
  });

  it("uses full synchronous commits so a signed transaction survives a power cut", () => {
    expect((db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous).toBe(2);
  });
});

describe("hot queries use an index", () => {
  beforeEach(() => {
    // Like a real history: nearly every trade is long finished, only a few are open. No ANALYZE, as in production.
    for (let i = 0; i < 60; i++) addExecution({ createdAt: new Date(Date.now() - i * 3_600_000).toISOString() });
    addExecution({ status: "pending" });
  });
  const noScan = (plans: string[]) => expect(plans.filter((p) => /^SCAN (executions|credits|events|deposits)\b/.test(p))).toEqual([]);

  it("the engine's polling query for open trades uses the status index, never a scan of the history", () => {
    const plans = plansOf(() => store.dueExecutions(["pending", "quoted", "simulated", "signed", "submitted"], 200));
    expect(plans.join("\n")).toContain("executions_status");
    noScan(plans);
    expect(store.dueExecutions(["pending"], 10)).toHaveLength(1);
  });

  it("the overview's 24-hour sums are bounded by time, not by status", () => {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const plans = plansOf(() =>
      db
        .prepare("SELECT COALESCE(SUM(usd_value),0) FROM executions WHERE kind IN ('auto_buy','manual_buy') AND status = 'confirmed' AND created_at >= ?")
        .get(since),
    );
    expect(plans.join("\n")).toMatch(/executions_(kind|created)\b.*created_at>/);
  });

  it("spent today (one strategy and all)", () => {
    const plans = plansOf(() => (store.spentTodayUsd(strategyId), store.spentTodayUsd()));
    noScan(plans);
    expect(plans.join("\n")).toMatch(/executions_(strategy|created)/);
  });

  it("per-token holdings of a strategy read the covering index only", () => {
    const plans = plansOf(() => store.acquiredByToken(strategyId));
    expect(plans.join("\n")).toContain("executions_acquired");
    noScan(plans);
  });

  it("cash held by a strategy uses the stablecoin-conversion index", () => {
    addExecution({ params: { cash: 1 }, usd: 5 });
    const plans = plansOf(() => store.cashHeldUsd(strategyId));
    expect(plans.join("\n")).toContain("executions_cash");
    expect(store.cashHeldUsd(strategyId)).toBe(5);
  });

  it("a strategy's trade list, a batch's credits, a wallet's deposits and filtered events", () => {
    expect(plansOf(() => store.listExecutions({ strategyId, limit: 20, offset: 0 })).join("\n")).toContain("executions_strategy");
    expect(plansOf(() => store.batchCredits("b1")).join("\n")).toContain("credits_batch");
    expect(plansOf(() => store.listDeposits({ walletId, limit: 20, offset: 0 })).join("\n")).toContain("deposits_wallet");
    expect(plansOf(() => store.listEvents({ level: "error", limit: 50 })).join("\n")).toContain("events_level");
    expect(plansOf(() => store.listEvents({ type: "auth.audit", limit: 50 })).join("\n")).toContain("events_type");
  });

  it("finding our own transaction by hash (the monitor asks for every arriving deposit) reads the tx_hash index, and the older-hash fallback is bounded by time", () => {
    const hash = `0x${"ab".repeat(32)}`;
    db.prepare("UPDATE executions SET tx_hash = ? WHERE id = ?").run(hash, addExecution({}));
    const hit = plansOf(() => store.executionByTxHash("solana", hash));
    expect(hit.join("\n")).toContain("executions_tx_hash");
    noScan(hit);
    expect(store.executionByTxHash("solana", hash)).not.toBeNull();
    // a hash that is not ours (a genuine deposit) reaches the fallback, which is limited to recent executions by the created_at index
    const miss = plansOf(() => store.executionByTxHash("solana", `0x${"cd".repeat(32)}`));
    expect(miss.join("\n")).toContain("executions_created");
    noScan(miss);
    expect(store.executionByTxHash("solana", `0x${"cd".repeat(32)}`)).toBeNull();
  });

  it("the activity feed: loose trades from the unbatched index, per-kind views from the kind index", () => {
    expect(plansOf(() => store.activityFeed({ type: "all", limit: 20, offset: 0 })).join("\n")).toContain("executions_unbatched");
    expect(plansOf(() => store.activityFeed({ type: "forward", limit: 20, offset: 0 })).join("\n")).toContain("executions_kind");
  });
});

describe("spentTodayUsd", () => {
  it("counts the UTC day exactly: first and last millisecond in, neighbouring days out", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    addExecution({ createdAt: "2026-06-14T23:59:59.999Z", usd: 100 });
    addExecution({ createdAt: "2026-06-15T00:00:00.000Z", usd: 1 });
    addExecution({ createdAt: "2026-06-15T23:59:59.999Z", usd: 2 });
    addExecution({ createdAt: "2026-06-16T00:00:00.000Z", usd: 1000 });
    expect(store.spentTodayUsd(strategyId)).toBe(3);
    expect(store.spentTodayUsd()).toBe(3);
  });

  it("skips failed, skipped, cancelled and held trades, other strategies and non-buys", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const at = "2026-06-15T09:00:00.000Z";
    addExecution({ createdAt: at, usd: 1 });
    addExecution({ createdAt: at, usd: 2, kind: "manual_buy", status: "submitted" });
    for (const status of ["failed", "skipped", "cancelled", "held"]) addExecution({ createdAt: at, usd: 50, status });
    addExecution({ createdAt: at, usd: 70, kind: "forward" });
    db.prepare(
      "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES ('s2', ?, 'solana', 's2', 1, '{}', ?, ?)",
    ).run(walletId, at, at);
    addExecution({ createdAt: at, usd: 9, strategy: "s2" });
    expect(store.spentTodayUsd(strategyId)).toBe(3);
    expect(store.spentTodayUsd()).toBe(12);
  });
});

describe("activeExecutionCount", () => {
  it("counts unfinished trades, optionally per chain", () => {
    addExecution({ status: "pending" });
    addExecution({ status: "submitted" });
    addExecution({ status: "confirmed" });
    addExecution({ status: "failed" });
    expect(store.activeExecutionCount()).toBe(2);
    expect(store.activeExecutionCount("solana")).toBe(2);
    expect(store.activeExecutionCount("ethereum")).toBe(0);
  });
});

describe("event retention", () => {
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const add = (type: string, daysAgo: number) =>
    db.prepare("INSERT INTO events (ts, level, type, message, data) VALUES (?, 'info', ?, 'm', NULL)").run(at(daysAgo), type);
  const types = () => (db.prepare("SELECT type FROM events ORDER BY id").all() as { type: string }[]).map((r) => r.type);

  it("drops operational events older than the retention but keeps audit entries and recent ones", () => {
    add("monitor.rpc", 40);
    add("auth.audit", 40);
    add("settings.audit", 400);
    add("executor.confirmed", 31);
    add("deposit", 29);
    add("deposit", 0);
    expect(store.pruneEvents(50_000, 30)).toBe(2);
    expect(types()).toEqual(["auth.audit", "settings.audit", "deposit", "deposit"]);
  });

  it("removes every operational event when none is recent", () => {
    add("monitor.rpc", 50);
    add("monitor.rpc", 45);
    add("auth.audit", 45);
    expect(store.pruneEvents(50_000, 30)).toBe(2);
    expect(types()).toEqual(["auth.audit"]);
  });

  it("keeps everything with a retention of 0 days, and still enforces the row cap", () => {
    for (let i = 0; i < 10; i++) add("deposit", 100);
    expect(store.pruneEvents(50_000, 0)).toBe(0);
    expect(store.pruneEvents(4, 0)).toBe(5);
    expect(types()).toHaveLength(5);
  });

  it("the row cap trims audit entries too, so the table can never grow without bound", () => {
    for (let i = 0; i < 20; i++) add("auth.audit", 0);
    store.pruneEvents(9, 30);
    expect(types()).toHaveLength(10);
  });

  it("runMaintenance applies the configured retention", () => {
    add("monitor.rpc", 90);
    add("deposit", 1);
    expect(runMaintenance(store, { eventMaxRows: 50_000, eventRetentionDays: 30 })).toBe(1);
    expect(types()).toEqual(["deposit"]);
  });
});

describe("closing", () => {
  it("folds the WAL into the main file so the data directory is self-contained", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-close-"));
    try {
      const path = join(dir, "a.sqlite");
      const file = openDb(path);
      const s = new Store(file);
      s.insertWallet({ id: "w", chain: "solana", address: "B".repeat(44), label: "x", role: "deposit", secret: null });
      closeDb(file);
      closeDb(file); // closing twice is harmless
      const reopened = openDb(path);
      expect(new Store(reopened).listWallets()).toHaveLength(1);
      closeDb(reopened);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
