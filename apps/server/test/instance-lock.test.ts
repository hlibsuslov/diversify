import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireInstanceLock, InstanceLockedError, LOCK_STALE_MS } from "../src/db/lock.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An engine that stops refreshing (crash, kill -9) leaves both of its lock files behind with this age. */
function ageLocks(ms: number): void {
  const t = new Date(Date.now() - ms);
  for (const f of ["diversify.lock", "accrue.lock"]) utimesSync(join(dir, f), t, t);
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
    ageLocks(LOCK_STALE_MS + 1000);
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    release();
  });

  it("does not take over a lock that is only a little old", () => {
    acquireInstanceLock(dir);
    ageLocks(LOCK_STALE_MS / 2);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
  });

  it("a stale engine that wakes up cannot release the lock of the engine that replaced it", () => {
    const stale = acquireInstanceLock(dir);
    ageLocks(LOCK_STALE_MS + 1000);
    const current = acquireInstanceLock(dir);
    stale();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(true);
    expect(existsSync(join(dir, "accrue.lock"))).toBe(true);
    current();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(false);
    expect(existsSync(join(dir, "accrue.lock"))).toBe(false);
  });

  it("holds the lock file of versions before 0.3 as well, so an older engine cannot start next to it", () => {
    const release = acquireInstanceLock(dir);
    expect(existsSync(join(dir, "diversify.lock"))).toBe(true);
    expect(existsSync(join(dir, "accrue.lock"))).toBe(true);
    release();
    expect(existsSync(join(dir, "diversify.lock"))).toBe(false);
    expect(existsSync(join(dir, "accrue.lock"))).toBe(false);
  });

  it("refuses to start while an older engine holds accrue.lock, and leaves no lock of its own behind", () => {
    // What a 0.2 engine writes and refreshes.
    writeFileSync(join(dir, "accrue.lock"), JSON.stringify({ token: "old-engine", pid: 1, since: new Date().toISOString() }));
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    expect(() => acquireInstanceLock(dir)).toThrow(/Another instance \(older version\) is running/);
    expect(existsSync(join(dir, "diversify.lock"))).toBe(false);
    expect(existsSync(join(dir, "accrue.lock"))).toBe(true);
  });

  it("takes over the accrue.lock of an older engine that crashed", () => {
    writeFileSync(join(dir, "accrue.lock"), JSON.stringify({ token: "old-engine", pid: 1, since: new Date().toISOString() }));
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dir, "accrue.lock"), old, old);
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(/Another diversify engine/);
    release();
  });
});
