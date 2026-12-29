import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE, type SplitPreview, type Strategy, type Wallet } from "@diversify/shared";
import { apiKeyAllowed, buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { closeDb, openDb } from "../src/db/db.ts";
import { type ExecutionRow, Store } from "../src/db/store.ts";

/**
 * The catch-up speed through the whole engine: what an existing installation keeps after the upgrade, what the API
 * accepts from older clients, and how the scheduler splits real batches after a basket change.
 */

const E18 = 10n ** 18n;
const usd = (n: number) => BigInt(n) * 10n ** 6n;
const [mUSD, mBTC, mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
const PASSWORD = "correct horse battery staple";
type Item = { token: string; weightBps: number };

describe("migration v10", () => {
  it("keeps the split of every strategy an existing database holds", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-catchup-"));
    try {
      const path = join(dir, "old.sqlite");
      // A database as 0.3.0-rc.2 left it: schema v8 (no not_before column yet), strategy configs with `rebalance` and no
      // catch-up speed. Opening it runs v9 (not_before) and v10 (catch-up speed).
      const first = openDb(path);
      new Store(first).insertWallet({ id: "w1", chain: "mock", address: `0x${"1".repeat(40)}`, label: "kept", role: "deposit", secret: null });
      const config = (extra: object) =>
        JSON.stringify({ triggerAssets: ["*"], percentBps: 2500, allocation: { mode: "basket", basketId: "b1" }, maxAssetsPerBuy: 1, ...extra });
      const insert = first.prepare(
        "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES (?, 'w1', 'mock', ?, 1, ?, '2026-12-01', '2026-12-01')",
      );
      insert.run("drift", "Drift", config({ rebalance: "drift" }));
      insert.run("weights", "Weights", config({ rebalance: "weights" }));
      insert.run("unset", "Saved without the field", config({})); // the old default was drift
      first.exec("ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd"); // v23: market quotes
      first.exec("DROP INDEX credits_transferred; ALTER TABLE credits DROP COLUMN transferred_from"); // v20: lane transfers (bridge_ops goes with v16 below)
      first.exec(
        "DROP TABLE strategy_lanes; DROP INDEX credits_deposit; CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL; ALTER TABLE credits DROP COLUMN reserved_for_lane",
      ); // v19: chain lanes
      first.exec("DROP INDEX credits_converted; ALTER TABLE credits DROP COLUMN converted_from"); // v18: conversions
      first.exec("DROP TABLE bridge_ops"); // v16: bridge operations
      first.exec("DROP TABLE token_logos; DROP INDEX tokens_coingecko"); // v15
      first.exec(
        "DROP INDEX events_group; ALTER TABLE events DROP COLUMN group_key; ALTER TABLE events DROP COLUMN last_ts; ALTER TABLE events DROP COLUMN count",
      ); // v14
      first.exec(
        "DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; ALTER TABLE strategies DROP COLUMN lifecycle; ALTER TABLE strategies DROP COLUMN close_plan; ALTER TABLE strategies DROP COLUMN closed_at; ALTER TABLE credits DROP COLUMN source_strategy_id",
      ); // v13
      first.exec("DROP INDEX credits_reserved; ALTER TABLE credits DROP COLUMN reserved_for; ALTER TABLE credits DROP COLUMN source_batch_id; DROP TABLE runs"); // v12
      first.exec("ALTER TABLE credits DROP COLUMN simulated; DROP TABLE asset_status"); // v11
      first.exec(
        "DROP INDEX executions_not_before; ALTER TABLE executions DROP COLUMN not_before; DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 8",
      );
      closeDb(first);

      const upgraded = openDb(path);
      expect(upgraded.prepare("PRAGMA user_version").get()).toEqual({ user_version: 35 });
      const store = new Store(upgraded);
      const speed = (id: string) => {
        const s = store.getStrategy(id)!;
        return [s.catchUpBps, s.rebalance];
      };
      expect(speed("drift")).toEqual([10_000, "drift"]);
      expect(speed("weights")).toEqual([0, "weights"]);
      expect(speed("unset")).toEqual([10_000, "drift"]);
      // Written into the stored config, not only worked out on read; the rest of the config is untouched.
      const stored = upgraded
        .prepare("SELECT id, json_extract(config, '$.catchUpBps') k, json_extract(config, '$.percentBps') p FROM strategies ORDER BY id")
        .all();
      expect(stored).toEqual([
        { id: "drift", k: 10_000, p: 2500 },
        { id: "unset", k: 10_000, p: 2500 },
        { id: "weights", k: 0, p: 2500 },
      ]);
      expect(store.listWallets().map((w) => w.label)).toEqual(["kept"]);
      closeDb(upgraded);

      // Opening again changes nothing: a speed set after the upgrade is never overwritten.
      const again = openDb(path);
      again.prepare("UPDATE strategies SET config = json_set(config, '$.catchUpBps', 3000) WHERE id = 'drift'").run();
      closeDb(again);
      const third = openDb(path);
      expect(new Store(third).getStrategy("drift")!.catchUpBps).toBe(3000);
      closeDb(third);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("through the engine", () => {
  let dir: string;
  let app: App;
  let server: FastifyInstance;

  async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await server.inject({ method, url, payload: body as object });
    return { status: res.statusCode, body: res.json() as T };
  }

  async function setupWallet(): Promise<Wallet> {
    expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
    const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
    expect(res.status).toBe(200);
    app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
    await app.monitor.tick("mock");
    return res.body;
  }

  async function newBasket(items: Item[]): Promise<string> {
    const res = await call<{ id: string }>("POST", "/api/baskets", { name: "Basket", chain: "mock", items });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.id;
  }

  async function strategy(walletId: string, basketId: string, patch: Record<string, unknown>): Promise<Strategy> {
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "Stack",
      enabled: true,
      walletId,
      percentBps: 10_000,
      triggerAssets: ["*"],
      allocation: { mode: "basket", basketId },
      maxAssetsPerBuy: 5,
      ...patch,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }

  async function editBasket(id: string, items: Item[]): Promise<void> {
    const b = app.store.getBasket(id)!;
    expect((await call("PUT", `/api/baskets/${id}`, { name: b.name, chain: b.chain, items })).status).toBe(200);
  }

  /** A deposit spent in full by the scheduler, every leg confirmed; returns the legs as stored. */
  async function buy(walletId: string, amount: bigint): Promise<ExecutionRow[]> {
    const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
    expect((await call("POST", "/api/deposits/simulate", { walletId, asset: mUSD, amount: amount.toString() })).status).toBe(200);
    await app.scheduler.tick();
    const legs = app.store.listExecutions({ limit: 500, offset: 0 }).items.filter((e) => !before.has(e.id));
    for (const l of legs) expect((await app.executor.drive(l.id)).status).toBe("confirmed");
    return legs.map((l) => app.store.getExecution(l.id)!);
  }
  const spent = (legs: ExecutionRow[], token: string) => Number(legs.find((l) => l.assetOut === token)?.amountIn ?? 0) / 1e6;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-catchup-"));
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    server = await buildServer(app);
  });
  afterEach(async () => {
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("API: catchUpBps wins, rebalance alone is mapped, neither starts at 0, and both are returned", async () => {
    const w = await setupWallet();
    const b = await newBasket([{ token: mBTC, weightBps: 10_000 }]);
    const share = { percentBps: 1_000 }; // several strategies on one wallet: together within 100%
    const speed = (s: Strategy) => [s.catchUpBps, s.rebalance];
    expect(speed(await strategy(w.id, b, share))).toEqual([0, "weights"]);
    expect(speed(await strategy(w.id, b, { ...share, rebalance: "drift" }))).toEqual([10_000, "drift"]);
    expect(speed(await strategy(w.id, b, { ...share, rebalance: "weights" }))).toEqual([0, "weights"]);
    expect(speed(await strategy(w.id, b, { ...share, catchUpBps: 3_000 }))).toEqual([3_000, "drift"]);
    expect(speed(await strategy(w.id, b, { ...share, rebalance: "weights", catchUpBps: 3_000 }))).toEqual([3_000, "drift"]);
    const both = await strategy(w.id, b, { ...share, rebalance: "drift", catchUpBps: 0 });
    expect(speed(both)).toEqual([0, "weights"]);

    // An older client sends back what it read, without the field it does not know: the speed follows rebalance.
    const { id, state: _state, createdAt: _c, updatedAt: _u, chain: _chain, catchUpBps: _k, ...legacy } = both;
    const edited = await call<Strategy>("PUT", `/api/strategies/${id}`, { ...legacy, rebalance: "drift" });
    expect(edited.status).toBe(200);
    expect(speed(edited.body)).toEqual([10_000, "drift"]);
    // A client that sends neither keeps the speed: an edit of something else does not change how batches are split.
    const { rebalance: _r, ...neither } = legacy;
    const gently = await call<Strategy>("PUT", `/api/strategies/${id}`, { ...neither, catchUpBps: 3_000 });
    expect(speed(gently.body)).toEqual([3_000, "drift"]);
    const renamed = await call<Strategy>("PUT", `/api/strategies/${id}`, { ...neither, name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(speed(renamed.body)).toEqual([3_000, "drift"]);
    expect((await call("POST", "/api/strategies", { ...legacy, catchUpBps: 10_001 })).status).toBe(400);
  });

  it("a token taken out of the basket still counts in what is held: the rest is measured against the whole portfolio", async () => {
    const w = await setupWallet();
    const b = await newBasket([
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 2500 },
      { token: mDOGE, weightBps: 2500 },
    ]);
    const s = await strategy(w.id, b, { catchUpBps: 10_000 });
    await buy(w.id, usd(100)); // about $50 BTC, $25 ETH, $25 DOGE

    await editBasket(b, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    const legs = await buy(w.id, usd(50));
    expect(legs.map((l) => l.assetOut)).not.toContain(mDOGE);
    // $150 after the buy, $75 each: BTC is $25 short, ETH $50. With DOGE left out ($125, $62.50 each) BTC would get only
    // $12.50 of it.
    expect(spent(legs, mBTC)).toBeCloseTo(16.7, 0);
    expect(spent(legs, mETH)).toBeCloseTo(33.3, 0);
    expect(Number(legs.find((l) => l.assetOut === mBTC)!.params.currentWeightBps)).toBeCloseTo(5000, -2);
    expect(app.store.getStrategy(s.id)!.catchUpBps).toBe(10_000);
  });

  it("a rotation catches up within its active basket: the other baskets' tokens do not count", async () => {
    const w = await setupWallet();
    const first = await newBasket([
      { token: mBTC, weightBps: 5000 },
      { token: mDOGE, weightBps: 5000 },
    ]);
    const second = await newBasket([
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    const s = await strategy(w.id, first, { catchUpBps: 10_000 });
    await buy(w.id, usd(100)); // $50 BTC, $50 DOGE

    // The second basket is the active slot from now on (the anchor an hour ago, weekly slots).
    const { id, createdAt: _c, updatedAt: _u, chain: _chain, ...input } = app.store.getStrategy(s.id)!;
    const anchor = new Date(Date.now() - 3_600_000).toISOString();
    const moved = await call("PUT", `/api/strategies/${id}`, {
      ...input,
      allocation: { mode: "rotation", period: "week", basketIds: [second, first], anchor },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const legs = await buy(w.id, usd(100));
    // Only BTC counts: $150 after the buy, $75 each, BTC $25 short and ETH $75. With DOGE counted ($200 after, $100
    // each) BTC would get a third.
    expect(spent(legs, mBTC)).toBeCloseTo(25, 0);
    expect(spent(legs, mETH)).toBeCloseTo(75, 0);
  });

  it("gently: a token added to the basket gets more than its weight, and the others keep being bought", async () => {
    const w = await setupWallet();
    const b = await newBasket([{ token: mBTC, weightBps: 10_000 }]);
    await strategy(w.id, b, { catchUpBps: 3_000 });
    await buy(w.id, usd(100));

    await editBasket(b, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    const legs = await buy(w.id, usd(100));
    // $200 after the buy, $100 each: ETH is $100 short, BTC is not. 70% by weight (35/35) and 30% to ETH.
    expect(spent(legs, mETH)).toBeCloseTo(65, 0);
    expect(spent(legs, mBTC)).toBeCloseTo(35, 0);
  });

  it("off: the batch follows the new weights whatever is held, and no holdings are read", async () => {
    const w = await setupWallet();
    const b = await newBasket([{ token: mBTC, weightBps: 10_000 }]);
    await strategy(w.id, b, {});
    await buy(w.id, usd(100));
    await editBasket(b, [
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 5000 },
    ]);
    const legs = await buy(w.id, usd(100));
    expect(spent(legs, mETH)).toBeCloseTo(50, 0);
    expect(spent(legs, mBTC)).toBeCloseTo(50, 0);
    expect(legs.every((l) => l.params.currentWeightBps === null)).toBe(true);
  });

  it("next-split: what the next buy is with the holdings now, for the saved basket or one about to be saved", async () => {
    const w = await setupWallet();
    const b = await newBasket([
      { token: mBTC, weightBps: 5000 },
      { token: mETH, weightBps: 2500 },
      { token: mDOGE, weightBps: 2500 },
    ]);
    const other = await newBasket([{ token: mBTC, weightBps: 10_000 }]);
    const s = await strategy(w.id, b, { catchUpBps: 10_000 });

    // Nothing bought: no current weights, the split follows the weights, no batch to go by yet.
    const before = await call<SplitPreview>("POST", `/api/strategies/${s.id}/next-split`, {});
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.heldUsd).toBe(0);
    expect(before.body.batchUsd).toBeNull();
    expect(before.body.rows.map((r) => [r.symbol, r.nextShareBps, r.status])).toEqual([
      ["mBTC", 5000, null],
      ["mETH", 2500, null],
      ["mDOGE", 2500, null],
    ]);

    await buy(w.id, usd(100));
    const now = await call<SplitPreview>("POST", `/api/strategies/${s.id}/next-split`, {});
    expect(now.body.basketId).toBe(b);
    expect(now.body.batchUsd).toBeCloseTo(100, 0);
    expect(now.body.heldUsd).toBeCloseTo(100, -1);
    expect(now.body.rows.every((r) => r.status === "on_target")).toBe(true);
    expect(now.body.batchesToTarget).toBe(0);

    // The same basket without DOGE, before it is saved: DOGE is kept and counted, BTC and ETH are under 50%.
    const proposed = {
      id: b,
      items: [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
    };
    const edit = await call<SplitPreview>("POST", `/api/strategies/${s.id}/next-split`, { basket: proposed });
    expect(edit.status).toBe(200);
    expect(edit.body.rows.map((r) => [r.symbol, r.inBasket, r.status])).toEqual([
      ["mBTC", true, "on_target"],
      ["mETH", true, "under"],
      ["mDOGE", false, "removed"],
    ]);
    expect(edit.body.rows.find((r) => r.symbol === "mETH")!.nextShareBps).toBeGreaterThan(5000);
    expect(edit.body.rows.find((r) => r.symbol === "mDOGE")!.nextShareBps).toBe(0);
    // Nothing was saved.
    expect(app.store.getBasket(b)!.items).toHaveLength(3);
    // And the next real batch is the one the preview showed.
    await editBasket(b, proposed.items);
    const legs = await buy(w.id, usd(100));
    for (const row of edit.body.rows.filter((r) => r.inBasket)) {
      const token = row.symbol === "mBTC" ? mBTC : mETH;
      expect(spent(legs, token)).toBeCloseTo(row.nextShareBps / 100, 0);
    }

    expect((await call("POST", `/api/strategies/${s.id}/next-split`, { basket: { id: other, items: proposed.items } })).status).toBe(400);
    // A draft that names no token is refused, not split.
    const junk = [{ token: "garbage-not-an-address-at-all", weightBps: 10_000 }];
    expect((await call("POST", `/api/strategies/${s.id}/next-split`, { basket: { id: b, items: junk } })).status).toBe(400);
    expect((await call("POST", "/api/strategies/nope/next-split", {})).status).toBe(404);
    expect(apiKeyAllowed("read", "POST", `/api/strategies/${s.id}/next-split`)).toBe(true);
  });

  it("the stablecoin share converted from another token counts once, as cash, not again as that stablecoin", async () => {
    const w = await setupWallet();
    const b = await newBasket([
      { token: mBTC, weightBps: 8000 },
      { token: "cash", weightBps: 2000 },
    ]);
    const s = await strategy(w.id, b, { catchUpBps: 10_000, triggerAssets: ["*", NATIVE] });
    // Native money: its 20% is converted into the chain's stablecoin (mUSD).
    expect((await call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: (E18 / 6n).toString() })).status).toBe(200);
    await app.scheduler.tick();
    for (const e of app.store.listExecutions({ limit: 50, offset: 0 }).items.filter((x) => x.strategyId === s.id))
      expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(app.store.cashHeldUsd(s.id)).toBeGreaterThan(15);
    expect(app.store.acquiredByToken(s.id).has(mUSD)).toBe(false);
    expect([...(await app.scheduler.holdingsUsd(app.store.getStrategy(s.id)!)).keys()].sort()).toEqual(["cash", mBTC].sort());
  });
});
