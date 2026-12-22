import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, type Db, openDb } from "../src/db/db.ts";
import { leasesOf, usedHdIndexes } from "../src/db/lease-store.ts";
import { Store } from "../src/db/store.ts";
import { freeWallets } from "../src/engine/wallet-pool.ts";

// v29 on a made-up database shaped like a real one: wallets with accounts 0 to 3 on three chains, a Solana wallet two archived strategies
// used before the one that runs there now, a strategy with a lane on BNB Smart Chain, a disabled wallet.

let dir: string;
let path: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-v29-"));
  path = join(dir, "old.sqlite");
  db = openDb(path);
});
afterEach(() => {
  closeDb(db);
  rmSync(dir, { recursive: true, force: true });
});

const CONFIG = JSON.stringify({
  triggerAssets: ["*"],
  percentBps: 10_000,
  catchUpBps: 10_000,
  rebalance: "drift",
  allocation: { mode: "basket", basketId: "b1" },
  destination: { mode: "hold" },
});

function strategy(
  id: string,
  walletId: string,
  chain: string,
  lifecycle: "open" | "archived" | "closing",
  createdAt: string,
  closedAt: string | null = null,
): void {
  db.prepare(
    "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at, lifecycle, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, walletId, chain, id, lifecycle === "open" ? 1 : 0, CONFIG, createdAt, createdAt, lifecycle, closedAt);
}

/** The database as the version before left it, at schema `version`. */
function production(version: number): void {
  const store = new Store(db);
  const add = (chain: "solana" | "bsc" | "ethereum", hdIndex: number) =>
    store.insertWallet({
      id: `${chain}-${hdIndex}`,
      chain,
      address: `${chain}-address-${hdIndex}`,
      label: `${chain} ${hdIndex}`,
      role: "deposit",
      secret: new Uint8Array([1]),
      keySource: "seed",
      derivationPath: null,
      hdIndex,
    });
  for (const i of [0, 1, 2, 3]) add("solana", i);
  for (const i of [0, 2]) add("bsc", i);
  for (const i of [0, 1]) add("ethereum", i);
  db.exec("UPDATE wallets SET enabled = 0 WHERE id = 'ethereum-1'");
  strategy("old-1", "solana-1", "solana", "archived", "2026-10-01T00:00:00.000Z", "2026-10-20T00:00:00.000Z");
  strategy("old-2", "solana-1", "solana", "archived", "2026-11-01T00:00:00.000Z", "2026-11-20T00:00:00.000Z");
  strategy("now", "solana-1", "solana", "open", "2026-12-01T00:00:00.000Z");
  strategy("lanes", "solana-2", "solana", "open", "2026-12-02T00:00:00.000Z");
  db.exec("INSERT INTO strategy_lanes (strategy_id, chain, wallet_id) VALUES ('lanes', 'solana', 'solana-2'), ('lanes', 'bsc', 'bsc-2')");
  store.setCursor("solana-1", "500");
  db.exec(`DROP TABLE wallet_leases; DROP TABLE hd_indexes; PRAGMA user_version = ${version}`);
}
const reopen = () => {
  closeDb(db);
  db = openDb(path);
};
const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
const open_ = () =>
  db
    .prepare("SELECT strategy_id, wallet_id, shared FROM wallet_leases WHERE released_at IS NULL ORDER BY strategy_id, wallet_id")
    .all()
    .map((r) => Object.values(r as object));

describe.each([27, 28])("from schema v%i", (version) => {
  it("every strategy keeps its wallet, the archived ones' leases are over, nothing is lost", () => {
    production(version);
    const before = [rows("wallets"), rows("strategies"), rows("strategy_lanes"), rows("cursors")];
    reopen();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 29 });
    expect([rows("wallets"), rows("strategies"), rows("strategy_lanes"), rows("cursors")]).toEqual(before);
    expect(open_()).toEqual([
      ["lanes", "bsc-2", 0],
      ["lanes", "solana-2", 0],
      ["now", "solana-1", 0],
    ]);
    // From the first block: a deposit on its way during the upgrade is the running strategy's, as before.
    expect(leasesOf(db, "solana-1")).toMatchObject([
      { strategyId: "old-1", releasedAt: "2026-10-20T00:00:00.000Z" },
      { strategyId: "old-2", releasedAt: "2026-11-20T00:00:00.000Z" },
      { strategyId: "now", releasedAt: null, leasedHeight: 0n, leasedAt: "2026-12-01T00:00:00.000Z" },
    ]);
    const store = new Store(db);
    expect((["solana", "bsc", "ethereum"] as const).map((c) => freeWallets(store, c).map((w) => w.id))).toEqual([["solana-3"], [], []]);
    // bsc-1 may have existed once: its account is not given out.
    expect([...usedHdIndexes(db, "bsc")].sort()).toEqual([0, 1, 2]);
  });
});

it("opening it again changes nothing, and what an older version did in between is caught up with", () => {
  production(27);
  reopen();
  const leases = rows("wallet_leases");
  reopen();
  expect(rows("wallet_leases")).toEqual(leases);

  // An older version, put back for a while, knows no leases: it opens one strategy, shares a wallet and closes another.
  strategy("made", "solana-3", "solana", "open", "2026-12-20T00:00:00.000Z");
  strategy("second", "solana-2", "solana", "open", "2026-12-20T00:00:00.000Z");
  db.exec("UPDATE strategies SET lifecycle = 'archived', enabled = 0, closed_at = '2026-12-21T00:00:00.000Z' WHERE id = 'now'");
  reopen();
  expect(open_()).toEqual([
    ["lanes", "bsc-2", 0],
    ["lanes", "solana-2", 1],
    ["made", "solana-3", 0],
    ["second", "solana-2", 1],
  ]);
  expect(leasesOf(db, "solana-1").at(-1)).toMatchObject({ strategyId: "now", releasedAt: "2026-12-21T00:00:00.000Z" });
});

it("a wallet several running strategies use becomes a shared one", () => {
  production(27);
  strategy("twin", "solana-1", "solana", "closing", "2026-12-03T00:00:00.000Z");
  reopen();
  expect(open_().filter((r) => r[1] === "solana-1")).toEqual([
    ["now", "solana-1", 1],
    ["twin", "solana-1", 1],
  ]);
});
