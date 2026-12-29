import { chmodSync, existsSync, readdirSync, renameSync, rmSync, statfsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LOCK_STALE_MS, lockAge } from "./lock.ts";

export const DB_FILE = "diversify.sqlite";
/** The database file of versions before 0.3 (the project's former name). Renamed to DB_FILE on the first start. */
export const LEGACY_DB_FILE = "accrue.sqlite";
/** What an engine before 0.3 keeps fresh while it runs. Only read, and only before its database is moved. */
const LEGACY_LOCK_FILE = "accrue.lock";
/** SQLite's write-ahead log and shared-memory index live next to the database and follow its name. */
const SIDE_FILES = ["-wal", "-shm"];

export class DataDirError extends Error {}

export function dbPath(dataDir: string): string {
  return join(dataDir, DB_FILE);
}

/** What a data directory holds: nothing yet, a database by the current or the former name, or (refused) both. */
export function dataDirState(dataDir: string): "empty" | "current" | "legacy" | "both" {
  const legacy = existsSync(join(dataDir, LEGACY_DB_FILE));
  const current = existsSync(dbPath(dataDir));
  return legacy && current ? "both" : legacy ? "legacy" : current ? "current" : "empty";
}

/**
 * Logged when the engine starts without a database. On a first install that is expected; after an upgrade from 0.2.x
 * with Docker it usually means the new compose file mounted a new, empty volume while the wallets are in the old one.
 */
export function emptyDataDirWarning(dataDir: string): string {
  return `No data found in ${dataDir}. If you are upgrading from accrue 0.2.x with Docker, your data is in the old volume: see UPGRADING.md`;
}

/**
 * Renames the database of a version before the rename (accrue.sqlite, with its -wal and -shm) to diversify.sqlite.
 * The caller holds the instance lock (acquireInstanceLock), which an engine before 0.3 doesn't know: one that still runs
 * is found by its own lock file and refused. Returns the line to log when a file was migrated, null when there was
 * nothing to do; calling it again is harmless. Both names present: refused with DataDirError, nothing is touched.
 */
export function migrateDataFiles(dataDir: string): string | null {
  const state = dataDirState(dataDir);
  if (state === "both") {
    throw new DataDirError(
      `Both ${LEGACY_DB_FILE} (written by a version before 0.3) and ${DB_FILE} are in ${dataDir}, so it is unclear which one ` +
        `holds your wallets. Nothing was changed. Keep the one you want and move the other out of the directory: usually ` +
        `${DB_FILE} is new and empty because the engine was started before the old data was copied in. See UPGRADING.md.`,
    );
  }
  if (state !== "legacy") return null;
  const age = lockAge(join(dataDir, LEGACY_LOCK_FILE));
  if (age !== null && age < LOCK_STALE_MS) {
    throw new DataDirError(
      `An older version is running on ${dataDir}: its ${LEGACY_LOCK_FILE} was refreshed ${Math.round(age / 1000)} s ago. Stop it first (Docker: ` +
        `\`docker compose down --remove-orphans\` with the old compose file, see UPGRADING.md); if none is running, start again in ` +
        `${Math.ceil((LOCK_STALE_MS - age) / 1000)} s. Nothing was changed.`,
    );
  }

  const legacy = join(dataDir, LEGACY_DB_FILE);
  const current = dbPath(dataDir);
  // Fold the write-ahead log into the main file first, so the database is complete in one file before it moves.
  const db = new DatabaseSync(legacy);
  try {
    const result = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
    if (result.busy !== 0) throw new DataDirError(`${legacy} is in use by another process; stop it and start again. Nothing was changed.`);
  } finally {
    db.close();
  }
  // Side files first and the database last: if this is interrupted, the next start finds accrue.sqlite and runs again.
  for (const suffix of SIDE_FILES) if (existsSync(legacy + suffix)) renameSync(legacy + suffix, current + suffix);
  renameSync(legacy, current);
  return `Migrated data file ${LEGACY_DB_FILE} -> ${DB_FILE}`;
}

/** How many of its own copies the engine keeps next to the database (the newest). */
export const UPDATE_COPIES_KEPT = 3;
/** Room left for the update itself (its write-ahead log) beside the copy. */
const UPDATE_ROOM_BYTES = 64 * 1024 * 1024;

/** The copies the engine made of this database before updates, oldest first: only files named exactly as it names them. */
function updateCopies(path: string, name = /^\.before-v\d+-\d{8}T\d{6}Z$/): string[] {
  const file = basename(path);
  return readdirSync(dirname(path))
    .filter((f) => f.startsWith(file) && name.test(f.slice(file.length)))
    .sort((a, b) => (a.slice(-16) < b.slice(-16) ? -1 : 1))
    .map((f) => join(dirname(path), f));
}

/**
 * A complete copy of the database as it is before an update to schema `to`: the schema only moves forward, so going back to the older
 * version needs it. Without room for it the update doesn't start and nothing is changed.
 */
export function copyBeforeUpdate(db: DatabaseSync, path: string, to: number, freeBytes?: number): string {
  // A copy that a power cut stopped is of no use, and may hold the room this one needs.
  for (const left of updateCopies(path, /^\.before-v\d+-\d{8}T\d{6}Z\.partial$/)) rmSync(left, { force: true });
  const free = freeBytes ?? roomIn(dirname(path));
  const { pages } = db.prepare("SELECT page_count * page_size AS pages FROM pragma_page_count, pragma_page_size").get() as { pages: number };
  const needed = pages + UPDATE_ROOM_BYTES;
  if (free < needed) {
    const mb = (n: number) => Math.ceil(n / 1_000_000);
    throw new DataDirError(
      `Not enough disk space in ${dirname(path)} to copy the database before updating it: ${mb(needed)} MB needed, ${mb(free)} MB free. ` +
        `Free some space and start again. Nothing was changed.`,
    );
  }
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  const target = `${path}.before-v${to}-${stamp}`;
  const partial = `${target}.partial`;
  try {
    db.prepare("VACUUM INTO ?").run(partial);
    chmodSync(partial, 0o600);
    renameSync(partial, target);
  } catch (err) {
    rmSync(partial, { force: true });
    throw new DataDirError(`The database could not be copied before updating it (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
  }
  return target;
}

/** Called once the update is committed: one that fails must not cost an older copy. */
export function dropOldCopies(path: string): void {
  for (const old of updateCopies(path).slice(0, -UPDATE_COPIES_KEPT)) if (statSync(old).isFile()) rmSync(old, { force: true });
}

const roomIn = (dir: string): number => {
  const s = statfsSync(dir);
  return s.bavail * s.bsize;
};
