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
function v21(audit: string | null): string {
  const path = join(dir, "old.sqlite");
  const db = openDb(path);
  const store = new Store(db);
  store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false, autoLanes: false, maxInTransitUsd: 300 } });
  if (audit) store.insertEvent("warn", "settings.audit", audit, null);
  db.exec("DROP TABLE lane_approvals; ALTER TABLE strategies DROP COLUMN lane_transfers; PRAGMA user_version = 21");
  closeDb(db);
  return path;
}

describe("lane transfers by default", () => {
  it("are on for a fresh install", () => {
    const store = new Store(openDb(":memory:"));
    expect(store.getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
    closeDb(store.db);
  });

  it("are turned on by v22 on an install whose owner never saved the cross-chain settings, keeping its limits", () => {
    const db = openDb(v21(null));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true, maxInTransitUsd: 300 });
    closeDb(db);
  });

  it("stay as the owner set them when the log has the owner's cross-chain choice", () => {
    const db = openDb(v21("Cross-chain off (max bridge fee 0.5%, min gain 1%; automatic lane transfers off, in transit up to $300, $1000 a day)"));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: false, autoLanes: false, maxInTransitUsd: 300 });
    closeDb(db);
  });

  it("are not kept off by another settings audit row", () => {
    const db = openDb(v21("Data sources changed: rpc"));
    expect(new Store(db).getSettings().crossChain).toMatchObject({ enabled: true, autoLanes: true });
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
