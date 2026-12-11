import { describe, expect, it } from "vitest";
import { activeBasket, intervalDue, nextIntervalRun, splitAmount, splitBatch } from "../src/engine/allocator.ts";

const items = [
  { token: "a", weightBps: 5000 },
  { token: "b", weightBps: 3000 },
  { token: "c", weightBps: 2000 },
];

describe("splitBatch", () => {
  it("splits by weights", () => {
    const legs = splitBatch({ items, mode: "weights", holdingsUsd: null, batchUsd: 100, maxAssets: 20, minLegUsd: null });
    expect(legs.map((l) => [l.token, l.shareBps])).toEqual([
      ["a", 5000],
      ["b", 3000],
      ["c", 2000],
    ]);
  });

  it("drift sends money to the most underweight token", () => {
    // Held: a $50, b $50, c $0 — c is 20% target but 0% actual.
    const holdings = new Map([
      ["a", 50],
      ["b", 50],
    ]);
    const legs = splitBatch({ items, mode: "drift", holdingsUsd: holdings, batchUsd: 10, maxAssets: 1, minLegUsd: null });
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ token: "c", shareBps: 10_000, targetWeightBps: 2000, currentWeightBps: 0 });
  });

  it("drift converges to target weights over repeated $10 buys", () => {
    const holdings = new Map<string, number>();
    for (let i = 0; i < 100; i++) {
      const [leg] = splitBatch({ items, mode: "drift", holdingsUsd: holdings, batchUsd: 10, maxAssets: 1, minLegUsd: null });
      holdings.set(leg!.token, (holdings.get(leg!.token) ?? 0) + 10);
    }
    expect(holdings.get("a")).toBeCloseTo(500, -1);
    expect(holdings.get("b")).toBeCloseTo(300, -1);
    expect(holdings.get("c")).toBeCloseTo(200, -1);
  });

  it("keeps the largest legs and drops dust legs", () => {
    const legs = splitBatch({ items, mode: "weights", holdingsUsd: null, batchUsd: 10, maxAssets: 20, minLegUsd: 2.5 });
    expect(legs.map((l) => l.token)).toEqual(["a", "b"]); // c would be $2 < $2.5
    expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
  });

  it("never loses base units when splitting amounts", () => {
    const parts = splitAmount(1_000_000_007n, [{ shareBps: 3333 }, { shareBps: 3333 }, { shareBps: 3334 }]);
    expect(parts.reduce((s, p) => s + p, 0n)).toBe(1_000_000_007n);
  });
});

describe("rotation", () => {
  const rotation = { mode: "rotation" as const, period: "week" as const, basketIds: ["ai", "memes", "defi"], anchor: "2026-12-07T00:00:00.000Z" };
  it("switches basket every week and wraps around", () => {
    expect(activeBasket(rotation, new Date("2026-12-09T10:00:00Z")).basketId).toBe("ai");
    expect(activeBasket(rotation, new Date("2026-12-14T00:00:00Z")).basketId).toBe("memes");
    expect(activeBasket(rotation, new Date("2026-12-22T00:00:00Z")).basketId).toBe("defi");
    expect(activeBasket(rotation, new Date("2026-12-28T00:00:00Z")).basketId).toBe("ai");
    expect(activeBasket(rotation, new Date("2026-12-09T10:00:00Z")).nextSwitchAt?.toISOString()).toBe("2026-12-14T00:00:00.000Z");
  });
  it("supports calendar months", () => {
    const monthly = { ...rotation, period: "month" as const, anchor: "2026-01-15T00:00:00.000Z" };
    expect(activeBasket(monthly, new Date("2026-02-14T00:00:00Z")).basketId).toBe("ai");
    expect(activeBasket(monthly, new Date("2026-02-15T00:00:00Z")).basketId).toBe("memes");
  });
});

describe("interval schedule", () => {
  it("fires daily at the given UTC time", () => {
    const s = { mode: "interval" as const, every: "day" as const, atUtc: "12:00", weekday: 1 };
    expect(nextIntervalRun(s, new Date("2026-12-09T13:00:00Z")).toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(intervalDue(s, new Date("2026-12-09T11:00:00Z"), new Date("2026-12-09T12:00:01Z"))).toBe(true);
    expect(intervalDue(s, new Date("2026-12-09T12:00:01Z"), new Date("2026-12-09T20:00:00Z"))).toBe(false);
  });
  it("fires weekly on the weekday", () => {
    const s = { mode: "interval" as const, every: "week" as const, atUtc: "09:30", weekday: 1 };
    expect(nextIntervalRun(s, new Date("2026-12-09T00:00:00Z")).toISOString()).toBe("2026-12-14T09:30:00.000Z"); // Monday
  });
  it("fires hourly at the given minute", () => {
    const s = { mode: "interval" as const, every: "hour" as const, atUtc: "00:15", weekday: 1 };
    expect(nextIntervalRun(s, new Date("2026-12-09T10:20:00Z")).toISOString()).toBe("2026-12-09T11:15:00.000Z");
  });
});
