import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CROSS_CHAIN } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";

// ADR 0005: lane transfers are on by default, and migration v22 turns them on for installs that never chose.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-v22-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A database as v21 left it, with the cross-chain settings stored off (`updateSettings` stores the whole merged object). */
/** The defaults before ADR 0005: what an install that never touched the cross-chain settings has stored. */
const OLD_DEFAULTS = { ...DEFAULT_CROSS_CHAIN, enabled: false, autoLanes: false };

function v21(audit: string | null, crossChain: Record<string, unknown> = OLD_DEFAULTS, bridged = false): string {
  const path = join(dir, "old.sqlite");
  const db = openDb(path);
  const store = new Store(db);
  store.updateSettings({ crossChain: crossChain as typeof OLD_DEFAULTS });
  if (audit) store.insertEvent("warn", "settings.audit", audit, null);
  if (bridged) {
    // Any bridge operation means the owner used cross-chain: their switches are a choice even when the audit rows were pruned.
    const cols = db.prepare("SELECT name, \"notnull\" nn, dflt_value d FROM pragma_table_info('bridge_ops')").all() as {
      name: string;
      nn: number;
      d: unknown;
    }[];
    const need = cols.filter((c) => c.nn && c.d === null);
    db.prepare(`INSERT INTO bridge_ops (${need.map((c) => c.name).join(",")}) VALUES (${need.map(() => "?").join(",")})`).run(
      ...need.map((c) =>
        c.name === "id" ? "br_old" : c.name.endsWith("_at") ? new Date().toISOString() : c.name === "amount" ? "1" : c.name === "state" ? "DELIVERED" : "x",
      ),
    );
  }
  db.exec(
    `ALTER TABLE tokens DROP COLUMN quote; ALTER TABLE tokens DROP COLUMN market_checked_at; ALTER TABLE tokens DROP COLUMN price_usd; DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; ALTER TABLE bridge_ops DROP COLUMN arrival_erased; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 21`,
  );
  closeDb(db);
  return path;
}

describe("lane transfers by default", () => {
  it("are on for a fresh install", () => {
    const store = new Store(openDb(":memory:"));
    expect(store.getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
    closeDb(store.db);
  });

  it("are turned on by v22 on an install that still has the old defaults stored", () => {
    const db = openDb(v21(null));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true, maxInTransitUsd: 500 });
    closeDb(db);
  });

  it("stay as stored when any cross-chain field differs from the old defaults: the owner touched them, even with the log pruned", () => {
    const db = openDb(v21(null, { ...OLD_DEFAULTS, maxInTransitUsd: 300 }));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: false, autoLanes: false, maxInTransitUsd: 300 });
    closeDb(db);
  });

  it("stay off on an install that has ever bridged, even with the old defaults stored and the log pruned", () => {
    const db = openDb(v21(null, OLD_DEFAULTS, true));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: false, autoLanes: false });
    closeDb(db);
  });

  it("stay as the owner set them when the log has the owner's cross-chain choice", () => {
    const db = openDb(v21("Cross-chain off (max bridge fee 0.5%, min gain 1%; automatic lane transfers off, in transit up to $300, $1000 a day)"));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: false, autoLanes: false });
    closeDb(db);
  });

  it("are not kept off by another settings audit row", () => {
    const db = openDb(v21("Data sources changed: rpc"));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true });
    closeDb(db);
  });

  it("keep automatic lane transfers off on an install that saved cross-chain on before that switch existed", () => {
    const db = openDb(v21(null, { enabled: true, maxBridgeFeePct: 0.5, minGainPct: 1 }));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: false });
    closeDb(db);
  });

  it("give every strategy its own switch, on", () => {
    const db = openDb(v21(null));
    const cols = db.prepare("SELECT name, dflt_value FROM pragma_table_info('strategies') WHERE name = 'lane_transfers'").all();
    expect(cols).toEqual([{ name: "lane_transfers", dflt_value: "1" }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'lane_approvals'").all()).toHaveLength(1);
    closeDb(db);
  });
});
