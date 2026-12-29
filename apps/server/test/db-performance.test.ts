import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyticsDaily } from "../src/api/routes-analytics.ts";
import type { App } from "../src/app.ts";
import { closeDb, openDb, type Db } from "../src/db/db.ts";
import { runMaintenance } from "../src/db/maintenance.ts";
import { MarketStore } from "../src/db/market-store.ts";
import { PriceDaysStore } from "../src/db/price-days-store.ts";
import { COLUMNS_BUT_QUOTE, Store } from "../src/db/store.ts";
import { errorReport } from "../src/engine/error-report.ts";
import { portfolio } from "../src/engine/portfolio.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { unsettledBuys } from "../src/engine/settlement.ts";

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
  "executions_bought",
  "executions_wallet",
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
  notBefore?: string;
}) {
  const kind = over.kind ?? "auto_buy";
  const id = `e${++seq}`;
  const at = over.createdAt ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, batch_id, asset_in, asset_out, amount_in, actual_out, usd_value, params, not_before, created_at, updated_at)
     VALUES (?, ?, 'paper', ?, 'solana', ?, ?, ?, 'USDC', ?, '100', '90', ?, ?, ?, ?, ?)`,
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
    over.notBefore ?? null,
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
    for (const method of ["get", "all", "run", "iterate"] as const) {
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

describe("schema", () => {
  it("creates the new indexes on a fresh database", () => {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    for (const index of NEW_INDEXES) expect(names).toContain(index);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 35 });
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
      first.exec("DROP INDEX executions_not_before"); // v9: the not_before column and its index
      first.exec("ALTER TABLE executions DROP COLUMN not_before");
      first.exec("ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd"); // v23: market quotes
      first.exec("DROP INDEX credits_transferred; ALTER TABLE credits DROP COLUMN transferred_from"); // v20: lane transfers (bridge_ops goes with v16 below)
      first.exec(
        "DROP TABLE strategy_lanes; DROP INDEX credits_deposit; CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL; ALTER TABLE credits DROP COLUMN reserved_for_lane",
      ); // v19: chain lanes
      first.exec("DROP INDEX credits_converted; ALTER TABLE credits DROP COLUMN converted_from"); // v18: conversions
      first.exec("DROP TABLE bridge_ops"); // v16: bridge operations
      first.exec("DROP TABLE token_logos; DROP INDEX tokens_coingecko"); // v15: the logo sources table and the CoinGecko id index
      first.exec(
        "DROP INDEX events_group; ALTER TABLE events DROP COLUMN group_key; ALTER TABLE events DROP COLUMN last_ts; ALTER TABLE events DROP COLUMN count",
      ); // v14
      first.exec(
        "DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; ALTER TABLE strategies DROP COLUMN lifecycle; ALTER TABLE strategies DROP COLUMN close_plan; ALTER TABLE strategies DROP COLUMN closed_at; ALTER TABLE credits DROP COLUMN source_strategy_id",
      ); // v13
      first.exec("DROP INDEX credits_reserved; ALTER TABLE credits DROP COLUMN reserved_for; ALTER TABLE credits DROP COLUMN source_batch_id; DROP TABLE runs"); // v12
      first.exec("ALTER TABLE credits DROP COLUMN simulated; DROP TABLE asset_status"); // v11: credits.simulated, asset availability
      first.exec(
        "DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 5",
      );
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

  it("upgrades a v8 database: its trades keep counting on the day they were created, and a delayed buy can be stored", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-mig-"));
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-14T15:00:00.000Z"));
      const path = join(dir, "v8.sqlite");
      // A v8 file: the same schema without what v9 adds, with a trade of today in it.
      const first = openDb(path);
      first.exec("DROP INDEX executions_not_before");
      first.exec("ALTER TABLE executions DROP COLUMN not_before");
      first.exec("ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd"); // v23: market quotes
      first.exec("DROP INDEX credits_transferred; ALTER TABLE credits DROP COLUMN transferred_from"); // v20: lane transfers (bridge_ops goes with v16 below)
      first.exec(
        "DROP TABLE strategy_lanes; DROP INDEX credits_deposit; CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL; ALTER TABLE credits DROP COLUMN reserved_for_lane",
      ); // v19: chain lanes
      first.exec("DROP INDEX credits_converted; ALTER TABLE credits DROP COLUMN converted_from"); // v18: conversions
      first.exec("DROP TABLE bridge_ops"); // v16: bridge operations
      first.exec("DROP TABLE token_logos; DROP INDEX tokens_coingecko"); // v15: the logo sources table and the CoinGecko id index
      first.exec(
        "DROP INDEX events_group; ALTER TABLE events DROP COLUMN group_key; ALTER TABLE events DROP COLUMN last_ts; ALTER TABLE events DROP COLUMN count",
      ); // v14
      first.exec(
        "DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; ALTER TABLE strategies DROP COLUMN lifecycle; ALTER TABLE strategies DROP COLUMN close_plan; ALTER TABLE strategies DROP COLUMN closed_at; ALTER TABLE credits DROP COLUMN source_strategy_id",
      ); // v13
      first.exec("DROP INDEX credits_reserved; ALTER TABLE credits DROP COLUMN reserved_for; ALTER TABLE credits DROP COLUMN source_batch_id; DROP TABLE runs"); // v12
      first.exec("ALTER TABLE credits DROP COLUMN simulated; DROP TABLE asset_status"); // v11
      first.exec(
        "DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 8",
      );
      first
        .prepare("INSERT INTO wallets (id, chain, address, label, role, enabled, created_at) VALUES ('w1', 'solana', ?, 'kept', 'deposit', 1, ?)")
        .run("A".repeat(44), "2026-12-01T00:00:00.000Z");
      first
        .prepare(
          "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES ('s1', 'w1', 'solana', 's', 1, '{}', ?, ?)",
        )
        .run("2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
      first
        .prepare(
          `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, asset_in, asset_out, amount_in, usd_value, params, created_at, updated_at)
           VALUES ('old', 'auto_buy', 'paper', 'confirmed', 'solana', 'w1', 's1', 'USDC', 'T', '100', 25, '{}', ?, ?)`,
        )
        .run("2026-12-14T10:00:00.000Z", "2026-12-14T10:00:00.000Z");
      closeDb(first);

      const upgraded = openDb(path);
      expect(upgraded.prepare("PRAGMA user_version").get()).toEqual({ user_version: 35 });
      expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'executions_not_before'").all()).toHaveLength(1);
      const s = new Store(upgraded);
      expect(s.getExecution("old")).toMatchObject({ status: "confirmed", usdValue: 25, notBefore: null });
      expect(s.spentTodayUsd("s1")).toBe(25);
      const delayed = s.insertExecution({
        kind: "auto_buy",
        mode: "paper",
        status: "pending",
        chain: "solana",
        walletId: "w1",
        depositId: null,
        strategyId: "s1",
        parentId: null,
        assetIn: "USDC",
        assetOut: "T",
        amountIn: "100",
        toAddress: null,
        notBefore: "2026-12-15T14:30:00.000Z",
      });
      expect(delayed?.notBefore).toBe("2026-12-15T14:30:00.000Z");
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
    // the buys that wait for a later day are found through their own small index, and no half reads a strategy's (or every
    // buy's) whole history through an index bounded by strategy or kind alone
    expect(plans.join("\n")).toContain("executions_not_before (not_before>? AND not_before<?)");
    expect(plans.join("\n")).not.toMatch(/USING INDEX executions_(strategy|kind) \((strategy_id|kind)=\?\)$/m);
  });

  it("the few open or failed buys are found by status, never by reading every buy of their kind", () => {
    const failed = addExecution({ status: "failed" });
    db.prepare("UPDATE executions SET txs = ? WHERE id = ?").run(JSON.stringify([{ label: "swap", state: "expired", signed: { hash: "0x1" } }]), failed);
    const plans = plansOf(() => (store.openBuysFrom(walletId, "USDC", "none"), unsettledBuys(store), unsettledBuys(store, walletId)));
    expect(plans.join("\n")).toContain("executions_status (status=?)");
    expect(plans.join("\n")).not.toContain("executions_kind");
    expect(store.openBuysFrom(walletId, "USDC", "none")).toHaveLength(1);
    expect(unsettledBuys(store, walletId).map((e) => e.id)).toEqual([failed]);
  });

  it("the books read a strategy's history in a fixed number of queries, however long it is", async () => {
    const queries = () => plansOf(() => reconcileStrategy(store, strategyId)).length;
    const before = queries();
    for (let i = 0; i < 100; i++) {
      const batchId = `b${i}`;
      db.prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES (?, ?, '{}', ?)").run(batchId, strategyId, new Date().toISOString());
      addExecution({ batchId });
    }
    expect(queries()).toBe(before);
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

  it("the money in transit to a strategy's lanes reads its transfers by strategy, then their credits by batch", () => {
    const plans = plansOf(() => store.inTransitCredits(strategyId));
    expect(plans.join("\n")).toContain("bridge_ops_strategy");
    expect(plans.join("\n")).toContain("credits_batch");
    noScan(plans);
  });

  it("the activity feed: loose trades from the unbatched index, per-kind views from the kind index", () => {
    expect(plansOf(() => store.activityFeed({ type: "all", limit: 20, offset: 0 })).join("\n")).toContain("executions_unbatched");
    expect(plansOf(() => store.activityFeed({ type: "forward", limit: 20, offset: 0 })).join("\n")).toContain("executions_kind");
  });

  it("the feed's failed view goes from the trades that failed to their batches, never from every batch to them", () => {
    for (const id of ["bought", "sent", "fine"])
      db.prepare("INSERT INTO batches (id, strategy_id, plan, created_at) VALUES (?, ?, '{}', ?)").run(id, strategyId, new Date().toISOString());
    addExecution({ batchId: "bought", status: "failed" });
    // The buy went through and the transfer after it did not: the batch counts as failed too.
    const buy = addExecution({ batchId: "sent" });
    db.prepare("UPDATE executions SET parent_id = ? WHERE id = ?").run(buy, addExecution({ kind: "forward", status: "failed" }));
    addExecution({ batchId: "fine" });
    const loose = addExecution({ status: "failed" });
    const failed = (limit: number, offset: number) => store.activityFeed({ type: "failed", limit, offset });
    const plans = plansOf(() => failed(20, 0));
    expect(plans.join("\n")).toContain("SEARCH b USING INDEX sqlite_autoindex_batches_1 (id=?)");
    expect(plans.join("\n")).not.toContain("SCAN b");
    expect(
      failed(20, 0)
        .items.map((i) => i.id)
        .sort(),
    ).toEqual(["bought", loose, "sent"].sort());
  });

  it("a page of the feed counts everything in the same read, and a page past the end still says how much there is", () => {
    const page = (offset: number) => store.activityFeed({ type: "all", limit: 20, offset });
    const reads = (fn: () => unknown) => {
      const prepared = vi.spyOn(db, "prepare");
      fn();
      const { length } = prepared.mock.calls;
      prepared.mockRestore();
      return length;
    };
    expect(reads(() => page(0))).toBe(1);
    expect(page(0)).toMatchObject({ total: 61, items: { length: 20 } });
    expect(page(1000)).toEqual({ items: [], total: 61 });
  });

  it("the confirmed purchases are read from their covering index alone, never from the trades themselves", () => {
    const app = { store, prices: { storedPrice: () => null } } as unknown as App;
    const plans = plansOf(() => (portfolio(app, {}), new PriceDaysStore(store).bought(), new MarketStore(store).inUse(["solana"])));
    const purchases = plans.filter((p) => /^(SCAN|SEARCH) executions\b/.test(p));
    expect(purchases).toHaveLength(4);
    for (const p of purchases) expect(p).toContain("USING COVERING INDEX executions_bought");
    expect(portfolio(app, {}).buys).toEqual({ live: 0, paper: 60 });
  });

  it("Home's figures read the confirmed buys from the same index, and of the rest only the few that are not confirmed", () => {
    addExecution({});
    const plans = plansOf(() => analyticsDaily({ store }));
    expect(plans).toContainEqual(expect.stringContaining("USING COVERING INDEX executions_bought"));
    expect(plans).toContainEqual(expect.stringContaining("USING INDEX executions_status"));
    expect(plans.filter((p) => /SCAN executions(?! USING COVERING INDEX executions_bought)/.test(p))).toEqual([]);
  });

  it("all trades of a wallet are read by wallet; its open ones still by status", () => {
    const plans = plansOf(() => store.listExecutions({ walletId, limit: 20, offset: 0 }));
    expect(plans.filter((p) => p.includes("executions_wallet (wallet_id=?"))).toHaveLength(2);
    expect(store.listExecutions({ walletId, limit: 20, offset: 0 })).toMatchObject({ total: 61, items: { length: 20 } });
    const open = plansOf(() => (store.openBuysFrom(walletId, "USDC", "none"), store.listExecutions({ walletId, status: "pending", limit: 20, offset: 0 })));
    expect(open.join("\n")).not.toContain("executions_wallet");
  });

  it("what succeeded since the errors is bounded by time, not by status", () => {
    const plans = plansOf(() => errorReport({ store } as App, { days: 7 }));
    expect(plans.join("\n")).toContain("SEARCH executions USING INDEX executions_created (created_at>?)");
    expect(plans.join("\n")).not.toContain("executions_status");
  });

  it("a page of tokens is ordered by keys alone, then its tokens are read by address, and its assessments in one read", () => {
    for (let i = 0; i < 30; i++) {
      const address = `T${String(i).padStart(2, "0")}`;
      store.upsertTokenSeed({ chain: "solana", address, symbol: address, name: "n", decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
      store.setKv(`tradability:solana:${address}`, { sizes: [], maxTradableUsd: null, status: "NO_ROUTE", checkedAt: "2026-12-26T00:00:00.000Z" });
    }
    const plans = plansOf(() => store.queryTokens({ sort: "symbol", limit: 5, offset: 20 } as Parameters<Store["queryTokens"]>[0]));
    expect(plans.join("\n")).toContain("SEARCH tokens USING INDEX sqlite_autoindex_tokens_1 (chain=? AND address=?)");
    const page = store.queryTokens({ sort: "symbol", limit: 5, offset: 20 } as Parameters<Store["queryTokens"]>[0]);
    expect(page.items.map((t) => t.address)).toEqual(["T20", "T21", "T22", "T23", "T24"]);
    expect(page.total).toBe(30);
    expect(plansOf(() => store.tradabilitySummaries(page.items)).filter((p) => /\bsettings\b/.test(p))).toHaveLength(1);
    expect(Object.keys(store.tradabilitySummaries(page.items))).toEqual(page.items.map((t) => `solana:${t.address}`));
  });
});

describe("potBuys", () => {
  it("reads every column of a buy but its quote: a column added to executions is added to its list too", () => {
    addExecution({});
    const [row] = [...store.potBuys(strategyId)];
    const { quote: _quote, ...whole } = store.getExecution("e" + seq)!;
    expect(row).toEqual({ buy: whole, returned: "0" });
    const read = new Set(Object.keys(db.prepare("SELECT * FROM executions").get() as object));
    expect(COLUMNS_BUT_QUOTE.split(/[\s,]+/).sort()).toEqual([...read].filter((c) => c !== "quote").sort());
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

  it("counts a buy planned to run later on the day it may first run, not on the day it was planned", () => {
    vi.useFakeTimers();
    const SATURDAY = "2026-12-12T16:00:00.000Z";
    const MONDAY_OPEN = "2026-12-14T14:30:00.000Z";
    addExecution({ createdAt: SATURDAY, notBefore: MONDAY_OPEN, usd: 60 }); // a stock leg planned while the US market was closed
    addExecution({ createdAt: SATURDAY, usd: 5 }); // the crypto leg of the same batch
    addExecution({ createdAt: "2026-12-14T15:00:00.000Z", usd: 7 });
    vi.setSystemTime(new Date("2026-12-12T20:00:00.000Z"));
    expect(store.spentTodayUsd(strategyId)).toBe(5);
    expect(store.spentTodayUsd()).toBe(5);
    vi.setSystemTime(new Date("2026-12-14T18:00:00.000Z"));
    expect(store.spentTodayUsd(strategyId)).toBe(67);
    expect(store.spentTodayUsd()).toBe(67);
  });

  it("a delayed buy counts on its day exactly: first and last millisecond in, neighbouring days out", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const before = "2026-06-01T00:00:00.000Z";
    addExecution({ createdAt: before, notBefore: "2026-06-14T23:59:59.999Z", usd: 100 });
    addExecution({ createdAt: before, notBefore: "2026-06-15T00:00:00.000Z", usd: 1 });
    addExecution({ createdAt: before, notBefore: "2026-06-15T23:59:59.999Z", usd: 2 });
    addExecution({ createdAt: before, notBefore: "2026-06-16T00:00:00.000Z", usd: 1000 });
    // planned today to run on another day: not today's
    addExecution({ createdAt: "2026-06-15T09:00:00.000Z", notBefore: "2026-06-16T13:30:00.000Z", usd: 10_000 });
    expect(store.spentTodayUsd(strategyId)).toBe(3);
    expect(store.spentTodayUsd()).toBe(3);
  });

  it("a delayed buy that slips past its day stays counted on the day it was due", () => {
    vi.useFakeTimers();
    // due Monday, still not bought on Tuesday (the emergency stop was on, say): Monday carries it, Tuesday does not see it
    addExecution({ createdAt: "2026-12-12T16:00:00.000Z", notBefore: "2026-12-14T14:30:00.000Z", usd: 60, status: "pending" });
    vi.setSystemTime(new Date("2026-12-15T15:00:00.000Z"));
    expect(store.spentTodayUsd(strategyId)).toBe(0);
    vi.setSystemTime(new Date("2026-12-14T15:00:00.000Z"));
    expect(store.spentTodayUsd(strategyId)).toBe(60);
  });

  it("leaves out a delayed buy that failed, was skipped or cancelled, is not a buy, belongs to no strategy (strategy caps), or is being sized", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T15:00:00.000Z"));
    const due = { createdAt: "2026-12-12T16:00:00.000Z", notBefore: "2026-12-14T14:30:00.000Z" };
    const sizing = addExecution({ ...due, usd: 1000 });
    addExecution({ ...due, usd: 4 });
    for (const status of ["failed", "skipped", "cancelled", "held"]) addExecution({ ...due, usd: 50, status });
    addExecution({ ...due, usd: 70, kind: "forward" });
    addExecution({ ...due, usd: 9, kind: "manual_buy", strategy: null }); // nobody's strategy: global caps only
    expect(store.spentTodayUsd(strategyId, [sizing])).toBe(4);
    expect(store.spentTodayUsd(undefined, [sizing])).toBe(13);
    expect(store.spentTodayUsd(strategyId)).toBe(1004);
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

  it("the record of what API keys sent has a cap of its own, and no age limit", () => {
    add("withdraw.apikey", 90);
    add("fund.apikey", 90);
    // Funding is not capped: a flood of it can't push out the sends.
    for (let i = 0; i < 30; i++) add("fund.apikey", 0);
    for (let i = 0; i < 30; i++) add("deposit", 0);
    store.pruneEvents(9, 30);
    expect(types()).toContain("withdraw.apikey");
    expect(types().filter((t) => t === "fund.apikey")).toHaveLength(10);
    for (let i = 0; i < 30; i++) add("withdraw.apikey", 0);
    store.pruneEvents(9, 30);
    expect(types().filter((t) => t === "withdraw.apikey")).toHaveLength(10);
    expect(types().filter((t) => t === "deposit")).toHaveLength(10);
  });

  it("API-key audit entries have a cap of their own: a flood of them never pushes out another audit entry", () => {
    add("vault.audit", 0);
    add("auth.audit", 0);
    for (let i = 0; i < 30; i++) add("apikey.audit", 0);
    add("deposit", 0);
    store.pruneEvents(9, 30);
    const left = types();
    expect(left.slice(0, 2)).toEqual(["vault.audit", "auth.audit"]);
    expect(left.filter((t) => t === "apikey.audit")).toHaveLength(10);
    expect(left).toContain("deposit");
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
