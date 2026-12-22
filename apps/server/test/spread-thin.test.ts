import { describe, expect, it } from "vitest";
import { owedAfter, splitBatch, type SplitInput } from "../src/engine/allocator.ts";
import { holdsSmallLegs } from "../src/engine/execution-mode.ts";

// ADR 0016: with "auto" a pot that can pay for one buy buys, the tokens most behind first, and what each token is ahead or behind is kept.

const items = (weights: number[]) => weights.map((weightBps, i) => ({ token: `T${i}`, weightBps }));
const auto = (over: Partial<SplitInput>): SplitInput => ({
  items: items([2000, 2000, 2000, 2000, 2000]),
  catchUpBps: 0,
  holdingsUsd: null,
  batchUsd: 2.475531,
  maxAssets: "auto",
  minLegUsd: 0.6085,
  owedUsd: new Map(),
  ...over,
});
const usdOf = (i: SplitInput, legs: ReturnType<typeof splitBatch>) => new Map(legs.map((l) => [l.token, (l.shareBps / 10_000) * i.batchUsd!]));

describe("which settings keep a small share in the pot", () => {
  const s = (maxAssetsPerBuy: "auto" | "all" | number, executionMode: "instant" | "adaptive" | "economy") =>
    holdsSmallLegs({ maxAssetsPerBuy, executionMode, maxFeePct: 1 });
  it('"auto" never does; "all" and a number in the accumulating modes do, as before', () => {
    expect([s("auto", "adaptive"), s("auto", "economy"), s("auto", "instant")]).toEqual([false, false, false]);
    expect([s("all", "instant"), s("all", "adaptive"), s(3, "adaptive"), s(3, "economy")]).toEqual([true, true, true, true]);
    expect(s(3, "instant")).toBe(false);
  });
});

describe("the pot of 2026-12-22: $2.48 over five tokens, smallest buy $0.61", () => {
  it("buys four, and the fifth goes first next time", () => {
    const first = auto({});
    const legs = splitBatch(first);
    expect(legs.map((l) => [l.token, l.shareBps])).toEqual([
      ["T0", 2500],
      ["T1", 2500],
      ["T2", 2500],
      ["T3", 2500],
    ]);
    const owed = owedAfter(first, legs, new Map());
    expect(owed.get("T4")).toBeCloseTo(0.4951, 4);
    // The four are ahead by what they got over their share: it is not forgotten.
    for (const t of ["T0", "T1", "T2", "T3"]) expect(owed.get(t)).toBeCloseTo(-0.1238, 4);
    const second = splitBatch(auto({ owedUsd: owed }));
    expect(second[0]!.token).toBe("T4");
  });

  it("a pot below one smallest buy still buys nothing", () => {
    expect(splitBatch(auto({ batchUsd: 0.6 }))).toEqual([]);
  });

  it("a token that waits this time gets no leg, and is owed its share", () => {
    const i = auto({ later: new Set(["T0"]) });
    const legs = splitBatch(i);
    expect(legs.map((l) => l.token)).toEqual(["T1", "T2", "T3", "T4"]);
    expect(owedAfter(i, legs, new Map()).get("T0")).toBeCloseTo(0.4951, 4);
  });

  it("money of a token set aside under redistribute leaves no debt on the tokens that got it", () => {
    const i = auto({ batchUsd: 100, exclude: new Set(["T0"]) });
    const owed = owedAfter(i, splitBatch(i), new Map());
    expect([...owed]).toEqual([["T0", expect.closeTo(20, 1)]]);
  });

  it("buys even when every token is ahead (their debts were made by a basket since edited)", () => {
    const i = auto({ owedUsd: new Map(items([2000, 2000, 2000, 2000, 2000]).map((x) => [x.token, -5])) });
    expect(splitBatch(i).length).toBeGreaterThan(0);
  });
});

/** Seeded, so a failure repeats. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("any basket, any deposits", () => {
  it("never plans more than the pot or a buy under the smallest, and what was bought stays within a few buys of the weights", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const n = 2 + Math.floor(r() * 9);
      const raw = Array.from({ length: n }, () => 1 + r() * 9);
      const sum = raw.reduce((a, b) => a + b, 0);
      const weights = raw.map((x) => Math.floor((x / sum) * 10_000));
      weights[0]! += 10_000 - weights.reduce((a, b) => a + b, 0);
      const list = items(weights);
      const min = 0.2 + r();
      const bought = new Map<string, number>();
      let owed = new Map<string, number>();
      let pot = 0;
      let total = 0;
      let largest = 0;
      for (let d = 0; d < 120; d++) {
        pot += 0.1 + r() * 4;
        const i = auto({ items: list, minLegUsd: min, batchUsd: pot, owedUsd: owed });
        const legs = splitBatch(i);
        // It waits only when it can't pay for one buy.
        expect(legs.length === 0, `seed ${seed}`).toBe(pot < min);
        if (legs.length === 0) continue;
        expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
        for (const [token, usd] of usdOf(i, legs)) {
          expect(usd, `seed ${seed}`).toBeGreaterThanOrEqual(min - 1e-9);
          bought.set(token, (bought.get(token) ?? 0) + usd);
        }
        owed = owedAfter(i, legs, owed);
        total += pot;
        largest = Math.max(largest, pot);
        pot = 0;
        // The ledger is the whole truth: what a token got differs from its weight's share by exactly what is written (rounding aside).
        for (const { token, weightBps } of list) {
          const due = (weightBps / 10_000) * total - (bought.get(token) ?? 0);
          expect(Math.abs(due - (owed.get(token) ?? 0)), `seed ${seed} ${token}`).toBeLessThan(0.02 * (d + 1));
        }
      }
      for (const { token, weightBps } of list)
        expect(Math.abs((bought.get(token) ?? 0) - (weightBps / 10_000) * total), `seed ${seed} ${token}`).toBeLessThan(largest + 2 * min);
    }
  });

  it("2 to 20 tokens, weights under 0.5% among them: owed plus bought is exactly the share, and the small one is bought", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const n = 2 + Math.floor(r() * 19);
      const tiny = 5 + Math.floor(r() * 45);
      const raw = Array.from({ length: n - 1 }, () => 1 + r() * 9);
      const sum = raw.reduce((a, b) => a + b, 0);
      const weights = raw.map((x) => Math.floor((x / sum) * (10_000 - tiny)));
      weights[0]! += 10_000 - tiny - weights.reduce((a, b) => a + b, 0);
      const list = items([...weights, tiny]);
      const small = `T${n - 1}`;
      const min = 0.61;
      const pot = 0.7 + r() * 5;
      const bought = new Map<string, number>();
      let owed = new Map<string, number>();
      let total = 0;
      while (total * (tiny / 10_000) < 6 * min + pot) {
        const i = auto({ items: list, minLegUsd: min, batchUsd: pot, owedUsd: owed });
        const legs = splitBatch(i);
        for (const [token, usd] of usdOf(i, legs)) bought.set(token, (bought.get(token) ?? 0) + usd);
        owed = owedAfter(i, legs, owed);
        total += pot;
      }
      for (const { token, weightBps } of list)
        expect(Math.abs((bought.get(token) ?? 0) + (owed.get(token) ?? 0) - (weightBps / 10_000) * total), `seed ${seed} ${token}`).toBeLessThan(1e-3);
      const share = (tiny / 10_000) * total;
      expect(Math.abs((bought.get(small) ?? 0) - share), `seed ${seed}: ${tiny} bps of ${total}`).toBeLessThan(pot + 2 * min);
      expect(bought.get(small) ?? 0, `seed ${seed}`).toBeGreaterThan(0);
    }
  });

  it("20 tokens, one at 0.44%, $2 at a time: it gets its $44 of $10,000", () => {
    const list = items([44, ...Array.from({ length: 18 }, () => 524), 524]);
    let owed = new Map<string, number>();
    let got = 0;
    for (let d = 0; d < 5_000; d++) {
      const i = auto({ items: list, minLegUsd: 0.61, batchUsd: 2, owedUsd: owed });
      const legs = splitBatch(i);
      got += usdOf(i, legs).get("T0") ?? 0;
      owed = owedAfter(i, legs, owed);
    }
    expect(got + (owed.get("T0") ?? 0)).toBeCloseTo(44, 1);
    expect(got).toBeGreaterThan(42);
  });
});
