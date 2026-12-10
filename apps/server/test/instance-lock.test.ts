import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireInstanceLock, InstanceLockedError, LOCK_STALE_MS } from "../src/db/lock.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "accrue-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("instance lock", () => {
  it("lets one engine in and refuses a second one on the same data directory", () => {
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    expect(() => acquireInstanceLock(dir)).toThrow(/Another Accrue engine/);
    release();
  });

  it("is free again after a release, and releasing twice is harmless", () => {
    const release = acquireInstanceLock(dir);
    release();
    release();
    expect(existsSync(join(dir, "accrue.lock"))).toBe(false);
    acquireInstanceLock(dir)();
  });

  it("takes over a lock nobody has refreshed for a while (the engine crashed)", () => {
    acquireInstanceLock(dir);
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dir, "accrue.lock"), old, old);
    const release = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    release();
  });

  it("does not take over a lock that is only a little old", () => {
    acquireInstanceLock(dir);
    const recent = new Date(Date.now() - LOCK_STALE_MS / 2);
    utimesSync(join(dir, "accrue.lock"), recent, recent);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
  });

  it("a stale engine that wakes up cannot release the lock of the engine that replaced it", () => {
    const stale = acquireInstanceLock(dir);
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dir, "accrue.lock"), old, old);
    const current = acquireInstanceLock(dir);
    stale();
    expect(existsSync(join(dir, "accrue.lock"))).toBe(true);
    current();
    expect(existsSync(join(dir, "accrue.lock"))).toBe(false);
  });
});
