import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A lock nobody has refreshed for this long belongs to a process that is gone (crash, kill -9, power cut). */
export const LOCK_STALE_MS = 20_000;
const HEARTBEAT_MS = 5_000;

export class InstanceLockedError extends Error {}

export const LOCK_FILE = "diversify.lock";
/**
 * The lock file of versions before 0.3 (the project's former name). A current engine holds it too, until 0.4.0: an older
 * engine started by mistake on the same data directory (an orphaned container, an old checkout) then refuses to start
 * instead of opening the migrated database under its old name.
 */
export const LEGACY_LOCK_FILE = "accrue.lock";

/**
 * One engine per data directory. Two engines on the same database would both pick up the same pending trade, so
 * starting a second container (an on-demand run next to an always-on one, a forgotten `docker compose run`) must fail
 * loudly instead of trading twice. The lock is a file refreshed every few seconds: it works across containers that share
 * the volume, and a crashed engine's lock expires on its own. Takes both diversify.lock and accrue.lock (see
 * LEGACY_LOCK_FILE). Returns the function that releases them.
 */
export function acquireInstanceLock(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true });
  const releaseCurrent = acquireLockFile(
    join(dataDir, LOCK_FILE),
    (age, wait) =>
      `Another diversify engine is using ${dataDir} (its lock was refreshed ${age} s ago). Stop it first; if none is running, start again in ${wait} s.`,
  );
  try {
    const releaseLegacy = acquireLockFile(
      join(dataDir, LEGACY_LOCK_FILE),
      (age, wait) =>
        `Another instance (older version) is running on ${dataDir}: its ${LEGACY_LOCK_FILE} was refreshed ${age} s ago. ` +
        `Stop it first (Docker: \`docker compose down --remove-orphans\` with the old compose file, see UPGRADING.md); ` +
        `if none is running, start again in ${wait} s.`,
    );
    return () => {
      releaseLegacy();
      releaseCurrent();
    };
  } catch (err) {
    releaseCurrent();
    throw err;
  }
}

/** One lock file: created exclusively, taken over once stale, refreshed while held. */
function acquireLockFile(path: string, busy: (ageSec: number, waitSec: number) => string): () => void {
  const token = randomUUID();
  const create = () => writeFileSync(path, JSON.stringify({ token, pid: process.pid, since: new Date().toISOString() }), { flag: "wx" });

  try {
    create();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const age = ageOf(path);
    if (age !== null && age < LOCK_STALE_MS) {
      throw new InstanceLockedError(busy(Math.round(age / 1000), Math.ceil((LOCK_STALE_MS - age) / 1000)));
    }
    rmSync(path, { force: true });
    create();
  }

  const heartbeat = setInterval(() => {
    try {
      const t = new Date();
      utimesSync(path, t, t);
    } catch {
      // The directory is gone or read-only: the engine's own database writes fail louder than this would.
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    clearInterval(heartbeat);
    try {
      if ((JSON.parse(readFileSync(path, "utf8")) as { token?: string }).token === token) rmSync(path, { force: true });
    } catch {
      // Already removed, or taken over by another engine after this one stalled.
    }
  };
}

/** Milliseconds since the lock was last refreshed, or null when it cannot be read. */
function ageOf(path: string): number | null {
  try {
    return Math.max(0, Date.now() - statSync(path).mtimeMs);
  } catch {
    return null;
  }
}
