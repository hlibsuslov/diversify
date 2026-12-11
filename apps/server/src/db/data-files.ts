import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DB_FILE = "diversify.sqlite";
/** The database file of versions before 0.3 (the project's former name). Renamed to DB_FILE on the first start. */
export const LEGACY_DB_FILE = "accrue.sqlite";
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
 * The caller holds both instance locks (acquireInstanceLock): no engine, old or new, has the database open. Returns the
 * line to log when a file was migrated, null when there was nothing to do; calling it again is harmless.
 * Both names present: refused with DataDirError, nothing is touched.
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
