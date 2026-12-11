import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DataDirError, dataDirState, emptyDataDirWarning, migrateDataFiles } from "../src/db/data-files.ts";
import { openDb } from "../src/db/db.ts";
import { acquireInstanceLock, InstanceLockedError } from "../src/db/lock.ts";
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

  it("is not migrated while an older engine holds accrue.lock: the start fails before the database is touched", () => {
    legacyDataDir();
    writeFileSync(join(dir, "accrue.lock"), JSON.stringify({ token: "old-engine", pid: 1, since: new Date().toISOString() }));
    // The order of main.ts: both locks first, the migration only with both held.
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    expect(files()).toEqual(["accrue.lock", "accrue.sqlite", "accrue.sqlite-wal"]);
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
