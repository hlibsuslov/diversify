/**
 * Home's failed-buys line: it shows the failures of the last 24 hours the owner has not looked at, and goes away once
 * they have, until a new one comes.
 */
import { describe, expect, it } from "vitest";
import { readSeen, unseenFailures, writeSeen } from "../src/features/home/attention.ts";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const at = (iso: string) => ({ createdAt: iso });

describe("unseen failures", () => {
  it("counts the failures of the last 24 hours newer than the last one seen", () => {
    const items = [at("2026-12-12T11:00:00Z"), at("2026-12-12T09:00:00Z"), at("2026-12-11T10:00:00Z")];
    expect(unseenFailures(items, 0, NOW)).toEqual({ count: 2, latest: Date.parse("2026-12-12T11:00:00Z") });
  });

  it("is empty once the newest failure was seen, and counts only what came after", () => {
    const items = [at("2026-12-12T11:00:00Z"), at("2026-12-12T09:00:00Z")];
    const seen = Date.parse("2026-12-12T11:00:00Z");
    expect(unseenFailures(items, seen, NOW).count).toBe(0);
    expect(unseenFailures([at("2026-12-12T11:30:00Z"), ...items], seen, NOW)).toEqual({ count: 1, latest: Date.parse("2026-12-12T11:30:00Z") });
  });

  it("does not depend on the order of the list and skips unreadable dates", () => {
    const items = [at("2026-12-12T09:00:00Z"), at("not a date"), at("2026-12-12T11:00:00Z")];
    expect(unseenFailures(items, 0, NOW)).toEqual({ count: 2, latest: Date.parse("2026-12-12T11:00:00Z") });
  });
});

describe("the seen mark", () => {
  it("is kept in storage and survives blocked storage", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    expect(readSeen(storage)).toBe(0);
    writeSeen(storage, 123);
    expect(readSeen(storage)).toBe(123);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => undefined,
    };
    expect(readSeen(blocked)).toBe(0);
    expect(() => writeSeen(blocked, 1)).not.toThrow();
  });
});
