import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyBeforeUpdate, DataDirError, dataDirState, dbPath, emptyDataDirWarning, migrateDataFiles } from "../src/db/data-files.ts";
import { openDb } from "../src/db/db.ts";
import { acquireInstanceLock, LOCK_STALE_MS } from "../src/db/lock.ts";
import { Store } from "../src/db/store.ts";

const SERVER = fileURLToPath(new URL("..", import.meta.url));
const WALLET = {
  id: "w1",
  chain: "mock" as const,
  address: "0x00000000000000000000000000000000000000aa",
  label: "Kept",
  role: "deposit" as const,
  secret: null,
};

let dir: string;
let source: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-files-"));
  source = mkdtempSync(join(tmpdir(), "diversify-files-src-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

/**
 * accrue.sqlite as an engine before 0.3 leaves it when it stops without a checkpoint (crash, power cut): the last
 * writes are only in accrue.sqlite-wal. Made by copying the files of a database that is still open.
 */
function legacyDataDir(target = dir): void {
  const db = openDb(join(source, "accrue.sqlite"));
  const store = new Store(db);
  store.setKv("vault", { marker: "from 0.2" });
  store.insertWallet(WALLET);
  copyFileSync(join(source, "accrue.sqlite"), join(target, "accrue.sqlite"));
  copyFileSync(join(source, "accrue.sqlite-wal"), join(target, "accrue.sqlite-wal"));
  db.close();
}

const files = () => readdirSync(dir).sort();
const read = () => {
  const store = new Store(openDb(join(dir, "diversify.sqlite")));
  try {
    return { vault: store.getKv("vault"), wallets: store.listWallets().map((w) => w.label) };
  } finally {
    store.db.close();
  }
};

/** Starts the real engine (src/main.ts) on a free port, waits for its banner and stops it. */
function startEngine(dataDir: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["src/main.ts"], {
      cwd: SERVER,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        DIVERSIFY_DATA_DIR: dataDir,
        DIVERSIFY_PORT: "0",
        DIVERSIFY_CHAINS: "mock",
        DIVERSIFY_AUTH: "wallet",
      },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`engine did not start in time\n${stdout}\n${stderr}`));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("is running at")) child.kill();
    });
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("exit", () => {
      clearTimeout(timer);
      resolve({ stdout, stderr });
    });
  });
}

describe("data file from before the rename", () => {
  it("moves to diversify.sqlite with the writes that were still in the WAL", () => {
    legacyDataDir();
    expect(statSync(join(dir, "accrue.sqlite-wal")).size).toBeGreaterThan(0);
    expect(dataDirState(dir)).toBe("legacy");

    expect(migrateDataFiles(dir)).toBe("Migrated data file accrue.sqlite -> diversify.sqlite");
    expect(files().filter((f) => f.startsWith("accrue"))).toEqual([]);
    expect(dataDirState(dir)).toBe("current");
    expect(read()).toEqual({ vault: { marker: "from 0.2" }, wallets: ["Kept"] });
  });

  it("is migrated once: the next start finds nothing to do", () => {
    legacyDataDir();
    migrateDataFiles(dir);
    const after = files();
    expect(migrateDataFiles(dir)).toBeNull();
    expect(files()).toEqual(after);
    expect(read().wallets).toEqual(["Kept"]);
  });

  it("has nothing to do in a new or an empty data directory", () => {
    expect(dataDirState(dir)).toBe("empty");
    expect(migrateDataFiles(dir)).toBeNull();
    expect(files()).toEqual([]);
  });

  it("warns at start-up that an empty data directory may be a new Docker volume next to the old one", () => {
    expect(emptyDataDirWarning("/data")).toBe(
      "No data found in /data. If you are upgrading from accrue 0.2.x with Docker, your data is in the old volume: see UPGRADING.md",
    );
  });

  it("refuses when both files are there and touches neither", () => {
    legacyDataDir();
    new Store(openDb(join(dir, "diversify.sqlite"))).db.close();
    const before = files().map((f) => [f, readFileSync(join(dir, f)).toString("base64")]);
    expect(dataDirState(dir)).toBe("both");
    expect(() => migrateDataFiles(dir)).toThrow(DataDirError);
    expect(() => migrateDataFiles(dir)).toThrow(/Both accrue.sqlite .* and diversify.sqlite are in .*Nothing was changed/s);
    expect(files().map((f) => [f, readFileSync(join(dir, f)).toString("base64")])).toEqual(before);
  });

  it("is not moved from under an engine before 0.3 that still runs on it, and is once that one is gone", () => {
    legacyDataDir();
    // What a 0.2 engine writes and refreshes every few seconds.
    writeFileSync(join(dir, "accrue.lock"), JSON.stringify({ token: "old-engine", pid: 1, since: new Date().toISOString() }));
    expect(() => migrateDataFiles(dir)).toThrow(DataDirError);
    expect(() => migrateDataFiles(dir)).toThrow(/older version is running.*docker compose down --remove-orphans.*Nothing was changed/s);
    expect(files()).toEqual(["accrue.lock", "accrue.sqlite", "accrue.sqlite-wal"]);

    // It crashed: nobody refreshes the lock any more.
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dir, "accrue.lock"), old, old);
    expect(migrateDataFiles(dir)).toBe("Migrated data file accrue.sqlite -> diversify.sqlite");
    expect(read().wallets).toEqual(["Kept"]);
  });

  it("is migrated by the engine at start-up, which warns only when there is no data at all", async () => {
    const empty = await startEngine(dir);
    expect(empty.stderr).toContain(emptyDataDirWarning(dir));
    expect(empty.stdout).not.toContain("Migrated data file");

    const upgraded = mkdtempSync(join(tmpdir(), "diversify-files-up-"));
    try {
      legacyDataDir(upgraded);
      const run = await startEngine(upgraded);
      expect(run.stdout).toContain("Migrated data file accrue.sqlite -> diversify.sqlite");
      expect(run.stderr).not.toContain("No data found");
      expect(readdirSync(upgraded)).toContain("diversify.sqlite");
      expect(readdirSync(upgraded)).not.toContain("accrue.sqlite");
    } finally {
      rmSync(upgraded, { recursive: true, force: true });
    }
  });

  it("is migrated by the CLI the same way", () => {
    legacyDataDir();
    const run = spawnSync(process.execPath, ["src/cli.ts", "status"], {
      cwd: SERVER,
      encoding: "utf8",
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DIVERSIFY_DATA_DIR: dir },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Migrated data file accrue.sqlite -> diversify.sqlite");
    expect(JSON.parse(run.stdout.slice(run.stdout.indexOf("{")))).toMatchObject({ wallets: 1 });
    expect(dataDirState(dir)).toBe("current");
    expect(files().filter((f) => f.endsWith(".lock"))).toEqual([]);
  });
});

describe("updating the database", () => {
  const files = () => readdirSync(dir).filter((f) => f.includes(".before-"));
  /** A database one schema version behind (the last migration can be run again), with a wallet in it. */
  function old(): string {
    const path = dbPath(dir);
    const db = openDb(path);
    new Store(db).insertWallet(WALLET);
    db.exec(
      "DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; ALTER TABLE bridge_ops DROP COLUMN arrival_erased; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; ALTER TABLE api_keys DROP COLUMN strategies; ALTER TABLE api_keys DROP COLUMN daily_buy_usd; ALTER TABLE api_keys DROP COLUMN daily_send_usd; ALTER TABLE api_keys DROP COLUMN expires_at; ALTER TABLE api_keys DROP COLUMN remote; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 26",
    );
    db.close();
    return path;
  }

  it("refuses a database newer than the code and changes nothing", () => {
    const path = old();
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version = 999");
    db.close();
    expect(() => openDb(path)).toThrow(DataDirError);
    expect(() => openDb(path)).toThrow(/newer version of diversify \(schema 999/);
    const again = new DatabaseSync(path);
    expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 999 });
    again.close();
    // The engine and the maintenance commands say it in one line, not with a stack trace.
    for (const entry of ["src/main.ts", "src/cli.ts"]) {
      const run = spawnSync(process.execPath, [join(SERVER, entry), "status"], {
        env: { ...process.env, DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", PORT: "0" },
        encoding: "utf8",
        timeout: 25_000,
      });
      expect(run.status, entry).toBe(1);
      expect(run.stderr, entry).toMatch(/newer version of diversify/);
      expect(run.stderr, entry).not.toMatch(/\n\s+at /);
    }
  }, 60_000);

  it("a command of the CLI doesn't update the database under a running engine", () => {
    const path = old();
    const cli = () =>
      spawnSync(process.execPath, ["src/cli.ts", "status"], {
        cwd: SERVER,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock" },
        encoding: "utf8",
        timeout: 25_000,
      });
    const version = () => {
      const db = new DatabaseSync(path);
      const v = db.prepare("PRAGMA user_version").get();
      db.close();
      return v;
    };
    const release = acquireInstanceLock(dir);
    try {
      const refused = cli();
      expect(refused.stderr).toMatch(/Another diversify engine is using/);
      expect(refused.status).toBe(1);
      expect(version()).toEqual({ user_version: 26 });
      expect(files().filter((f) => f.includes(".before-"))).toEqual([]);
      openDb(path).close(); // the engine updates it itself
      expect(cli().status).toBe(0); // and commands work next to it again
    } finally {
      release();
    }
  }, 60_000);

  it("copies the database, with its data and its version, before the first migration; a new one and a current one are not copied", () => {
    const path = old();
    expect(files()).toEqual([]);
    openDb(path).close();
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/^diversify\.sqlite\.before-v\d+-\d{8}T\d{6}Z$/);
    const copy = new DatabaseSync(join(dir, files()[0]!));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 26 });
    expect(copy.prepare("SELECT label FROM wallets").all()).toEqual([{ label: "Kept" }]);
    copy.close();
    openDb(path).close();
    expect(files()).toHaveLength(1);
  });

  it("keeps the last three of its own copies and never touches another file", () => {
    const path = old();
    const own = ["20260101T000000Z", "20260201T000000Z", "20260301T000000Z"].map((t) => `diversify.sqlite.before-v20-${t}`);
    const others = ["diversify.sqlite.before-v20-mine", "diversify.sqlite.before-v20-20250101T000000Z.keep", "backup.before-v20-20250101T000000Z"];
    for (const f of [...own, ...others]) writeFileSync(join(dir, f), "x");
    openDb(path).close();
    expect(files()).toEqual(expect.arrayContaining([...others, ...own.slice(1)]));
    expect(files()).not.toContain(own[0]);
    expect(files()).toHaveLength(6);
  });

  it("leaves the database as it was, and no copy, when an update fails", () => {
    const path = old();
    const kept = ["20260101T000000Z", "20260201T000000Z", "20260301T000000Z"].map((t) => `diversify.sqlite.before-v20-${t}`);
    for (const f of kept) writeFileSync(join(dir, f), "x");
    const db = new DatabaseSync(path);
    // Its columns are there already, and none can be made twice.
    db.exec("PRAGMA user_version = 20");
    db.close();
    expect(() => openDb(path)).toThrow();
    const after = new DatabaseSync(path);
    expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 20 });
    after.close();
    expect(files().sort()).toEqual(kept);
  });

  it("clears its own unfinished copy of an interrupted start, before it looks for room", () => {
    const path = old();
    const left = "diversify.sqlite.before-v27-20260101T000000Z.partial";
    const other = "diversify.sqlite.before-v27-mine.partial";
    for (const f of [left, other]) writeFileSync(join(dir, f), "x");
    const db = new DatabaseSync(path);
    expect(() => copyBeforeUpdate(db, path, 27, 1_000_000)).toThrow(/Not enough disk space/);
    db.close();
    expect(files()).toEqual([other]);
  });

  it("doesn't start the update without room for the copy", () => {
    const path = old();
    const db = new DatabaseSync(path);
    expect(() => copyBeforeUpdate(db, path, 27, 1_000_000)).toThrow(/Not enough disk space .* 1 MB free.*Nothing was changed/s);
    db.close();
    expect(files()).toEqual([]);
  });
});
