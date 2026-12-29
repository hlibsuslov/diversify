import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireInstanceLock, InstanceLockedError, LOCK_STALE_MS } from "../src/db/lock.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An engine that stops refreshing (crash, kill -9) leaves its lock file behind with this age. */
function ageLock(ms: number): void {
  const t = new Date(Date.now() - ms);
  utimesSync(join(dir, "diversify.lock"), t, t);
}

describe("instance lock", () => {
  it("lets one engine in and refuses a second one on the same data directory", () => {
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    expect(() => acquireInstanceLock(dir)).toThrow(/Another diversify engine/);
    release();
  });

  it("is free again after a release, and releasing twice is harmless", () => {
    const release = acquireInstanceLock(dir);
    release();
    release();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(false);
    acquireInstanceLock(dir)();
  });

  it("takes over a lock nobody has refreshed for a while (the engine crashed)", () => {
    acquireInstanceLock(dir);
    ageLock(LOCK_STALE_MS + 1000);
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    release();
  });

  it("does not take over a lock that is only a little old", () => {
    acquireInstanceLock(dir);
    ageLock(LOCK_STALE_MS / 2);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
  });

  it("a stale engine that wakes up cannot release the lock of the engine that replaced it", () => {
    const stale = acquireInstanceLock(dir);
    ageLock(LOCK_STALE_MS + 1000);
    const current = acquireInstanceLock(dir);
    stale();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(true);
    current();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(false);
  });

  it("is one file: the lock of versions before 0.3 is no longer held", () => {
    const release = acquireInstanceLock(dir);
    expect(readdirSync(dir)).toEqual(["diversify.lock"]);
    release();
    expect(readdirSync(dir)).toEqual([]);
  });
});
