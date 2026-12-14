import { describe, expect, it } from "vitest";
import {
  activeBasket,
  batchesToTarget,
  foldAlternatives,
  holdingsInScope,
  intervalDue,
  nextIntervalRun,
  nextSplit,
  owedAfter,
  splitAmount,
  splitBatch,
  type Leg,
  type SplitInput,
} from "../src/engine/allocator.ts";

const items = [
  { token: "a", weightBps: 5000 },
  { token: "b", weightBps: 3000 },
  { token: "c", weightBps: 2000 },
];

/** splitBatch as released in 0.3.0-rc.1, before the catch-up speed: the reference for k = 0 and k = 10000. Do not edit. */
function legacySplitBatch(input: {
  items: { token: string; weightBps: number }[];
  mode: "weights" | "drift";
  holdingsUsd: Map<string, number> | null;
  batchUsd: number | null;
  maxAssets: number;
  minLegUsd: number | null;
}): Leg[] {
  const { items } = input;
  const holdings = input.holdingsUsd;
  const totalHeld = holdings ? items.reduce((s, i) => s + (holdings.get(i.token) ?? 0), 0) : 0;
  const current = (token: string) => (holdings && totalHeld > 0 ? Math.round(((holdings.get(token) ?? 0) / totalHeld) * 10_000) : null);

  let raw: { token: string; score: number }[];
  if (input.mode === "drift" && holdings && input.batchUsd !== null && input.batchUsd > 0) {
    const after = totalHeld + input.batchUsd;
    raw = items.map((i) => ({ token: i.token, score: Math.max(0, (i.weightBps / 10_000) * after - (holdings.get(i.token) ?? 0)) }));
    if (raw.every((r) => r.score <= 0)) raw = items.map((i) => ({ token: i.token, score: i.weightBps }));
  } else {
    raw = items.map((i) => ({ token: i.token, score: i.weightBps }));
  }

  raw = raw
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, input.maxAssets));
  if (input.minLegUsd !== null && input.batchUsd !== null) {
    while (raw.length > 1) {
      const sum = raw.reduce((s, r) => s + r.score, 0);
      const smallest = raw[raw.length - 1]!;
      if ((smallest.score / sum) * input.batchUsd >= input.minLegUsd) break;
      raw.pop();
    }
  }
  const sum = raw.reduce((s, r) => s + r.score, 0);
  const legs = raw.map((r) => ({
    token: r.token,
    shareBps: Math.floor((r.score / sum) * 10_000),
    targetWeightBps: items.find((i) => i.token === r.token)!.weightBps,
    currentWeightBps: current(r.token),
  }));
  const remainder = 10_000 - legs.reduce((s, l) => s + l.shareBps, 0);
  if (legs[0]) legs[0].shareBps += remainder;
  return legs;
}

/** Deterministic pseudo-random numbers (mulberry32), so a failing case can be replayed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A random basket (weights sum to 10000) with holdings of its own tokens only, as the old split saw them. */
/** The old split knew only numeric caps: a random case has one. */
function randomCase(r: () => number): Omit<SplitInput, "catchUpBps"> & { maxAssets: number } {
  const n = 1 + Math.floor(r() * 8);
  const cuts = Array.from({ length: n - 1 }, () => 1 + Math.floor(r() * 9_999)).sort((x, y) => x - y);
  const bounds = [0, ...cuts, 10_000];
  const weights = bounds.slice(1).map((b, i) => b - bounds[i]!);
  // Equal cuts would make a 0 weight, which a basket can't have: the largest weight pays for the lift.
  const fixed = weights.map((w) => Math.max(1, w));
  const largest = fixed.indexOf(Math.max(...fixed));
  fixed[largest]! -= fixed.reduce((s, w) => s + w, 0) - 10_000;
  const basket = fixed.map((weightBps, i) => ({ token: `t${i}`, weightBps }));
  const kind = r();
  let holdings: Map<string, number> | null = null;
  if (kind > 0.15) {
    holdings = new Map();
    for (const it of basket) {
      const x = r();
      if (x < 0.2) continue; // never bought
      holdings.set(it.token, x < 0.3 ? 0 : Math.round(r() * 1_000_000) / 100);
    }
  }
  const b = r();
  const batchUsd = b < 0.05 ? null : b < 0.1 ? 0 : Math.round(r() * 50_000) / 100;
  const minLegUsd = r() < 0.5 ? null : Math.round(r() * 2_000) / 100;
  return { items: basket, holdingsUsd: holdings, batchUsd, maxAssets: 1 + Math.floor(r() * 20), minLegUsd };
}

const share = (legs: Leg[], token: string) => legs.find((l) => l.token === token)?.shareBps ?? 0;
const run = (input: Omit<SplitInput, "maxAssets" | "minLegUsd"> & Partial<SplitInput>) => splitBatch({ maxAssets: 20, minLegUsd: null, ...input });

/** Whether every leg of the old split, as stored (whole bps), clears the minimum: there the new rule changes nothing. */
const clearsMinimum = (legs: Leg[], c: Omit<SplitInput, "catchUpBps">) =>
  c.minLegUsd === null || c.batchUsd === null || legs.every((l) => (l.shareBps / 10_000) * c.batchUsd! >= c.minLegUsd!);

describe("catch-up speed", () => {
  it("k = 0 is exactly the old split by weights, k = 10000 exactly the old drift, wherever the old split kept every leg at the minimum", () => {
    const r = prng(13);
    let compared = 0;
    for (let n = 0; n < 5_000; n++) {
      const c = randomCase(r);
      for (const [catchUpBps, mode] of [
        [0, "weights"],
        [10_000, "drift"],
      ] as const) {
        const legacy = legacySplitBatch({ ...c, mode });
        if (!clearsMinimum(legacy, c)) continue;
        compared++;
        expect(splitBatch({ ...c, catchUpBps }), `case ${n}`).toEqual(legacy);
      }
    }
    expect(compared).toBeGreaterThan(9_000);
  });

  it("never plans a leg below the minimum, nor more legs than the batch pays for at it, nor any leg for a batch below it", () => {
    const r = prng(29);
    for (let n = 0; n < 5_000; n++) {
      const c = randomCase(r);
      const min = c.minLegUsd;
      const batch = c.batchUsd;
      if (min === null || min <= 0 || batch === null) continue;
      for (const catchUpBps of [0, 3_000, 10_000]) {
        const legs = splitBatch({ ...c, catchUpBps });
        if (batch < min) {
          expect(legs, `case ${n}`).toEqual([]);
          continue;
        }
        expect(legs.length, `case ${n}`).toBeGreaterThan(0);
        expect(legs.length, `case ${n}`).toBeLessThanOrEqual(Math.floor(batch / min + 1e-9));
        for (const l of legs) expect((l.shareBps / 10_000) * batch, `case ${n}`).toBeGreaterThanOrEqual(min);
        expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
      }
    }
  });

  it("splits (1 − k) by weight and k to the tokens under target", () => {
    // $900 held: a and b exactly on 50/50, c nothing. c added at 20% (a 40%, b 40%).
    const added = [
      { token: "a", weightBps: 4000 },
      { token: "b", weightBps: 4000 },
      { token: "c", weightBps: 2000 },
    ];
    const holdings = new Map([
      ["a", 450],
      ["b", 450],
    ]);
    // After a $100 batch c should hold $200; a and b, $400 each, are over target already.
    const at = (catchUpBps: number) => run({ items: added, catchUpBps, holdingsUsd: holdings, batchUsd: 100 });
    expect(share(at(0), "c")).toBe(2000);
    expect(share(at(10_000), "c")).toBe(10_000);
    // 0.7 · 20% + 0.3 · 100%; a and b keep being bought: 0.7 · 40% each.
    const gently = at(3_000);
    expect(share(gently, "c")).toBeCloseTo(4400, -1);
    expect(share(gently, "a")).toBeCloseTo(2800, -1);
    expect(share(gently, "b")).toBeCloseTo(2800, -1);
    expect(gently.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
  });

  it("treats a speed outside 0…10000 as the nearest end", () => {
    const holdings = new Map([
      ["a", 100],
      ["b", 10],
    ]);
    const input = { items, holdingsUsd: holdings, batchUsd: 10 };
    expect(run({ ...input, catchUpBps: -5 })).toEqual(run({ ...input, catchUpBps: 0 }));
    expect(run({ ...input, catchUpBps: 20_000 })).toEqual(run({ ...input, catchUpBps: 10_000 }));
  });

  it("adding a token: at full speed it takes whole batches until it reaches its weight, gently it takes a part", () => {
    // $1,000 in a and b; d is added at 25%. The issue's example: about the next $330 all go to d at full speed.
    const basket = [
      { token: "a", weightBps: 3750 },
      { token: "b", weightBps: 3750 },
      { token: "d", weightBps: 2500 },
    ];
    const held = (catchUpBps: number) => {
      const h = new Map([
        ["a", 500],
        ["b", 500],
      ]);
      let onlyD = 0;
      for (let i = 0; i < 60; i++) {
        const legs = run({ items: basket, catchUpBps, holdingsUsd: h, batchUsd: 10 });
        if (legs.length === 1 && legs[0]!.token === "d") onlyD += 10;
        for (const l of legs) h.set(l.token, (h.get(l.token) ?? 0) + (l.shareBps / 10_000) * 10);
      }
      return { h, onlyD };
    };
    const fast = held(10_000);
    expect(fast.onlyD).toBeGreaterThanOrEqual(320);
    expect(fast.onlyD).toBeLessThanOrEqual(340);
    // Gently every token keeps being bought, and d still gets more than its 25%.
    const gently = held(3_000);
    expect(gently.onlyD).toBe(0);
    expect(gently.h.get("d")!).toBeGreaterThan(0.25 * 600);
    expect(gently.h.get("a")!).toBeGreaterThan(500);
  });

  it("reweighting: a weight raised catches up, a weight lowered is bought less, never sold", () => {
    const basket = [
      { token: "a", weightBps: 7000 },
      { token: "b", weightBps: 3000 },
    ];
    const holdings = new Map([
      ["a", 500],
      ["b", 500],
    ]);
    // Was 50/50. After $100, a should hold $770 and b $330; b is over target already.
    expect(run({ items: basket, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 100 }).map((l) => [l.token, l.shareBps])).toEqual([["a", 10_000]]);
    const gently = run({ items: basket, catchUpBps: 3_000, holdingsUsd: holdings, batchUsd: 100 });
    expect(share(gently, "a")).toBeCloseTo(7900, -1); // 0.7 · 70% + 0.3 · 100%
    expect(share(gently, "b")).toBeCloseTo(2100, -1); // 0.7 · 30%
    expect(run({ items: basket, catchUpBps: 0, holdingsUsd: holdings, batchUsd: 100 }).map((l) => l.shareBps)).toEqual([7000, 3000]);
  });

  it("removing a token: it is never bought, and it still counts in what is held", () => {
    // c was taken out; a and b are 50/50 now. Held: a $200, b $400, c $300.
    const basket = [
      { token: "a", weightBps: 5000 },
      { token: "b", weightBps: 5000 },
    ];
    const holdings = new Map([
      ["a", 200],
      ["b", 400],
      ["c", 300],
    ]);
    const legs = run({ items: basket, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 90 });
    expect(legs.map((l) => l.token)).not.toContain("c");
    // Against the whole $990 after the buy each should hold $495: a is $295 short, b $95. Leaving c out ($690 after the
    // buy, $345 each) would send everything to a.
    expect(share(legs, "a")).toBeCloseTo((295 / 390) * 10_000, -1);
    expect(share(legs, "b")).toBeCloseTo((95 / 390) * 10_000, -1);
    // Its share of what is held is measured against all of it too: a is 200 of 900.
    expect(legs.find((l) => l.token === "a")!.currentWeightBps).toBe(2222);
    // Without catch-up the removed token changes nothing in the split.
    expect(run({ items: basket, catchUpBps: 0, holdingsUsd: holdings, batchUsd: 90 }).map((l) => l.shareBps)).toEqual([5000, 5000]);
  });
});

describe("nextSplit", () => {
  // a on target, b over, d new, c taken out of the basket; e taken out and sold off elsewhere (nothing held).
  const basket = [
    { token: "a", weightBps: 4000 },
    { token: "b", weightBps: 4000 },
    { token: "d", weightBps: 2000 },
  ];
  const holdings = new Map([
    ["a", 400],
    ["b", 500],
    ["c", 100],
    ["e", 0],
  ]);
  const input: SplitInput = { items: basket, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 100, maxAssets: 20, minLegUsd: null };

  it("shows each token against its target, the basket first, then what is held outside it", () => {
    const p = nextSplit(input);
    expect(p.heldUsd).toBe(1000);
    expect(p.rows.map((r) => [r.token, r.targetWeightBps, r.currentWeightBps, r.status, r.inBasket])).toEqual([
      ["a", 4000, 4000, "on_target", true],
      ["b", 4000, 5000, "over", true],
      ["d", 2000, 0, "under", true],
      ["c", 0, 1000, "removed", false],
    ]);
    // The next-buy column is the scheduler's own split.
    const legs = splitBatch(input);
    expect(p.rows.map((r) => r.nextShareBps)).toEqual(["a", "b", "d", "c"].map((t) => share(legs, t)));
    expect(p.rows.find((r) => r.token === "d")!.nextShareBps).toBeGreaterThan(8000);
  });

  it("within 2 points of the target is on target, beyond it is not", () => {
    const at = (a: number) =>
      nextSplit({
        ...input,
        items: basket.slice(0, 2).map((i) => ({ ...i, weightBps: 5000 })),
        holdingsUsd: new Map([
          ["a", a],
          ["b", 100 - a],
        ]),
      }).rows[0]!.status;
    expect(at(52)).toBe("on_target");
    expect(at(48)).toBe("on_target");
    expect(at(52.5)).toBe("over");
    expect(at(47.5)).toBe("under");
  });

  it("before the first buy nothing has a current weight or a status", () => {
    const p = nextSplit({ ...input, holdingsUsd: null });
    expect(p.heldUsd).toBe(0);
    expect(p.rows.every((r) => r.currentWeightBps === null && r.status === null && r.inBasket)).toBe(true);
    expect(p.rows.map((r) => r.nextShareBps)).toEqual([4000, 4000, 2000]);
  });
});

describe("batchesToTarget", () => {
  // $400 of a, a new b at 50/50, $100 a batch.
  const input: SplitInput = {
    items: [
      { token: "a", weightBps: 5000 },
      { token: "b", weightBps: 5000 },
    ],
    catchUpBps: 10_000,
    holdingsUsd: new Map([["a", 400]]),
    batchUsd: 100,
    maxAssets: 20,
    minLegUsd: null,
  };
  it("counts the batches until every token is within 2 points of its target", () => {
    // Fast: b takes 4 whole batches. Off: a's share falls as 1/n and is at 52% after 96 batches.
    expect(batchesToTarget(input)).toBe(4);
    expect(batchesToTarget({ ...input, catchUpBps: 0 })).toBe(96);
    const gently = batchesToTarget({ ...input, catchUpBps: 3_000 })!;
    expect(gently).toBeGreaterThan(4);
    expect(gently).toBeLessThan(96);
  });
  it("is 0 on target, and null without a batch value, past the limit, or when one token per buy never reaches the others", () => {
    expect(
      batchesToTarget({
        ...input,
        holdingsUsd: new Map([
          ["a", 51],
          ["b", 49],
        ]),
      }),
    ).toBe(0);
    expect(batchesToTarget({ ...input, batchUsd: null })).toBeNull();
    expect(batchesToTarget({ ...input, batchUsd: 0 })).toBeNull();
    expect(batchesToTarget({ ...input, catchUpBps: 0 }, 95)).toBeNull();
    // Off with one token per buy: always the first of two equal weights, so b never gets anything.
    expect(batchesToTarget({ ...input, catchUpBps: 0, maxAssets: 1 })).toBeNull();
    // A batch below the smallest leg buys nothing, so it never gets there.
    expect(batchesToTarget({ ...input, minLegUsd: 150 })).toBeNull();
    // A removed token counts, and it is on target only at 2% or less: $400 of c is 2% of $20,000, 196 batches on.
    expect(
      batchesToTarget({
        ...input,
        holdingsUsd: new Map([
          ["a", 0],
          ["c", 400],
        ]),
      }),
    ).toBe(196);
  });
});

describe("holdingsInScope", () => {
  const holdings = new Map([
    ["a", 100],
    ["x", 900],
  ]);
  it("one basket: everything the strategy bought counts, tokens out of the basket included", () => {
    expect(holdingsInScope(holdings, { mode: "basket", basketId: "b1" }, ["a", "b"])).toEqual(holdings);
  });
  it("a rotation catches up within the active basket only", () => {
    const rotation = { mode: "rotation" as const, period: "week" as const, basketIds: ["b1", "b2"], anchor: "2026-12-07T00:00:00.000Z" };
    const scoped = holdingsInScope(holdings, rotation, ["a", "b"]);
    expect([...scoped]).toEqual([["a", 100]]);
    // a holds $100, b nothing: the next $100 all goes to b. With x (another slot's token) counted it would be split 45/55.
    const basket = [
      { token: "a", weightBps: 5000 },
      { token: "b", weightBps: 5000 },
    ];
    expect(run({ items: basket, catchUpBps: 10_000, holdingsUsd: scoped, batchUsd: 100 }).map((l) => [l.token, l.shareBps])).toEqual([["b", 10_000]]);
    expect(share(run({ items: basket, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 100 }), "b")).toBeCloseTo(5500, -1);
  });
});

describe("splitBatch", () => {
  it("splits by weights", () => {
    const legs = splitBatch({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 100, maxAssets: 20, minLegUsd: null });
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
    const legs = splitBatch({ items, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 10, maxAssets: 1, minLegUsd: null });
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ token: "c", shareBps: 10_000, targetWeightBps: 2000, currentWeightBps: 0 });
  });

  it("drift converges to target weights over repeated $10 buys", () => {
    const holdings = new Map<string, number>();
    for (let i = 0; i < 100; i++) {
      const [leg] = splitBatch({ items, catchUpBps: 10_000, holdingsUsd: holdings, batchUsd: 10, maxAssets: 1, minLegUsd: null });
      holdings.set(leg!.token, (holdings.get(leg!.token) ?? 0) + 10);
    }
    expect(holdings.get("a")).toBeCloseTo(500, -1);
    expect(holdings.get("b")).toBeCloseTo(300, -1);
    expect(holdings.get("c")).toBeCloseTo(200, -1);
  });

  it("keeps the largest legs and drops dust legs", () => {
    const legs = splitBatch({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 10, maxAssets: 20, minLegUsd: 2.5 });
    expect(legs.map((l) => l.token)).toEqual(["a", "b"]); // c would be $2 < $2.5
    expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
  });

  it("plans no leg at all for a batch below the minimum, where it used to plan one", () => {
    expect(splitBatch({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 2.4, maxAssets: 20, minLegUsd: 2.5 })).toEqual([]);
    expect(splitBatch({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 2.5, maxAssets: 20, minLegUsd: 2.5 }).map((l) => l.token)).toEqual(["a"]);
  });

  it("plans at most as many legs as the batch pays for at the minimum", () => {
    // Seven equal weights, $4.40 and a $1.20 floor: three legs of $1.47, not seven of $0.63.
    const seven = Array.from({ length: 7 }, (_, i) => ({ token: `t${i}`, weightBps: i === 0 ? 1_432 : 1_428 }));
    const legs = splitBatch({ items: seven, catchUpBps: 0, holdingsUsd: null, batchUsd: 4.4, maxAssets: 20, minLegUsd: 1.2 });
    expect(legs).toHaveLength(3);
    expect(legs.every((l) => (l.shareBps / 10_000) * 4.4 >= 1.2)).toBe(true);
    // Exactly three times the minimum still makes three, whatever the float division says.
    expect(splitBatch({ items: seven, catchUpBps: 0, holdingsUsd: null, batchUsd: 0.3, maxAssets: 20, minLegUsd: 0.1 }).length).toBeLessThanOrEqual(3);
  });

  it("holds the smallest leg to the minimum as its share is stored, in whole bps", () => {
    // Three equal scores: a third of $3 is exactly $1, but the stored share is 3333 bps, $0.9999, below a $1 minimum.
    const thirds = [
      { token: "a", weightBps: 3000 },
      { token: "b", weightBps: 3000 },
      { token: "c", weightBps: 3000 },
    ];
    const legs = splitBatch({ items: thirds, catchUpBps: 0, holdingsUsd: null, batchUsd: 3, maxAssets: 20, minLegUsd: 1 });
    expect(legs.map((l) => l.token)).toEqual(["a", "b"]);
  });

  it("never loses base units when splitting amounts", () => {
    const parts = splitAmount(1_000_000_007n, [{ shareBps: 3333 }, { shareBps: 3333 }, { shareBps: 3334 }]);
    expect(parts.reduce((s, p) => s + p, 0n)).toBe(1_000_000_007n);
  });
});

describe('maxAssets "auto"', () => {
  it("is as many tokens as the minimum leg allows: the same split as no cap at all", () => {
    const r = prng(41);
    for (let n = 0; n < 2_000; n++) {
      const c = randomCase(r);
      for (const catchUpBps of [0, 3_000, 10_000]) {
        expect(splitBatch({ ...c, catchUpBps, maxAssets: "auto" }), `case ${n}`).toEqual(splitBatch({ ...c, catchUpBps, maxAssets: 1_000 }));
      }
    }
  });

  it("buys every token of a basket bigger than 20 when the batch pays for it", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({ token: `t${i}`, weightBps: 400 }));
    expect(run({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 1_000, maxAssets: "auto", minLegUsd: 5 })).toHaveLength(25);
    expect(run({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 1_000, maxAssets: 20, minLegUsd: 5 })).toHaveLength(20);
    // The floor still caps it: $40 at $5 a leg is eight legs.
    expect(run({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: 40, maxAssets: "auto", minLegUsd: 5 })).toHaveLength(8);
  });
});

describe('maxAssets "all" and hold: every token keeps the share its weight gives it', () => {
  const seven = [
    { token: "AAVE", weightBps: 2250 },
    { token: "UNI", weightBps: 1950 },
    { token: "LINK", weightBps: 1450 },
    { token: "ENA", weightBps: 1450 },
    { token: "ONDO", weightBps: 1450 },
    { token: "LIT", weightBps: 770 },
    { token: "FT", weightBps: 680 },
  ];
  const base = { items: seven, catchUpBps: 0, holdingsUsd: null, maxAssets: "all" as const };

  it("is a leg for every token with a weight, whatever the batch pays for, like no cap at all", () => {
    const legs = splitBatch({ ...base, batchUsd: 100, minLegUsd: null, hold: true });
    expect(legs.map((l) => l.token)).toEqual(["AAVE", "UNI", "LINK", "ENA", "ONDO", "LIT", "FT"]);
    expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
    expect(legs.every((l) => !l.small)).toBe(true);
    // Without hold "all" is what "auto" is: the floor drops the legs it must.
    expect(splitBatch({ ...base, batchUsd: 14.4, minLegUsd: 1.2 })).toEqual(splitBatch({ ...base, maxAssets: "auto", batchUsd: 14.4, minLegUsd: 1.2 }));
  });

  it("flags the legs below the smallest leg instead of dropping them, and the others keep their own shares", () => {
    const legs = splitBatch({ ...base, batchUsd: 14.4, minLegUsd: 1.2, hold: true });
    expect(legs).toHaveLength(7);
    expect(legs.filter((l) => l.small).map((l) => l.token)).toEqual(["LIT", "FT"]);
    // The bought legs' shares are the weights': nothing of the held legs went to them.
    expect(legs.filter((l) => !l.small).map((l) => l.shareBps)).toEqual([2250, 1950, 1450, 1450, 1450]);
    expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
  });

  it("flags every leg when none is worth a buy, and plans nothing for a batch below the smallest leg", () => {
    expect(splitBatch({ ...base, batchUsd: 4.4, minLegUsd: 1.2, hold: true }).every((l) => l.small)).toBe(true);
    expect(splitBatch({ ...base, batchUsd: 1, minLegUsd: 1.2, hold: true })).toEqual([]);
  });

  it("buys at most maxLegs, the largest first, and holds the rest", () => {
    const legs = splitBatch({ ...base, batchUsd: 100, minLegUsd: 1, maxLegs: 3, hold: true });
    expect(legs.filter((l) => !l.small).map((l) => l.token)).toEqual(["AAVE", "UNI", "LINK"]);
    expect(legs.filter((l) => l.small)).toHaveLength(4);
  });

  it("never holds back the stablecoin share, which is no swap", () => {
    const legs = splitBatch({
      ...base,
      items: [
        { token: "cash", weightBps: 500 },
        { token: "AAVE", weightBps: 9_500 },
      ],
      batchUsd: 10,
      minLegUsd: 1,
      hold: true,
    });
    expect(legs.find((l) => l.token === "cash")!.small).toBeUndefined();
  });

  it("holds the legs of a number of tokens too, among the ones it picked", () => {
    const legs = splitBatch({ ...base, maxAssets: 3, batchUsd: 3, minLegUsd: 1, hold: true });
    expect(legs.map((l) => l.token)).toEqual(["AAVE", "UNI", "LINK"]);
    expect(legs.map((l) => l.small === true)).toEqual([false, false, true]); // 2250 : 1950 : 1450 of $3 = $1.20, $1.04, $0.77
  });

  it("owes nothing for a leg that is held: its money is kept for its token", () => {
    const input = { ...base, batchUsd: 14.4, minLegUsd: 1.2, hold: true };
    const legs = splitBatch(input);
    expect(owedAfter(input, legs, new Map()).size).toBe(0);
  });
});

describe("alternatives of a basket item", () => {
  it("fold into the item's holdings, whichever of them was bought, and leave the others as they are", () => {
    const holdings = new Map([
      ["a", 10],
      ["a2", 5],
      ["z", 3],
    ]);
    const folded = foldAlternatives(holdings, [{ token: "a", alternatives: ["a2", "a3"] }, { token: "b" }]);
    expect([...folded]).toEqual([
      ["a", 15],
      ["z", 3],
    ]);
    expect(foldAlternatives(holdings, [{ token: "a" }, { token: "b" }])).toBe(holdings); // nothing to fold: untouched
    expect(holdings.get("a2")).toBe(5); // the input is never changed
  });
});

describe("what catch-up off owes the tokens a fee floor leaves out", () => {
  // The basket of issue #26: seven tokens, a $4.40 batch and a $1.20 smallest leg.
  const issue = [
    { token: "AAVE", weightBps: 2250 },
    { token: "UNI", weightBps: 1950 },
    { token: "LINK", weightBps: 1450 },
    { token: "ENA", weightBps: 1450 },
    { token: "ONDO", weightBps: 1450 },
    { token: "LIT", weightBps: 770 },
    { token: "FT", weightBps: 680 },
  ];
  const batch = (owedUsd: Map<string, number>, extra: Partial<SplitInput> = {}): SplitInput => ({
    items: issue,
    catchUpBps: 0,
    holdingsUsd: null,
    batchUsd: 4.4,
    maxAssets: 20,
    minLegUsd: 1.2,
    owedUsd,
    ...extra,
  });
  /** Batches in a row, each owing what the one before left out: the USD each token got, and every leg. */
  const run = (n: number, extra: Partial<SplitInput> = {}) => {
    let owed = new Map<string, number>();
    const got = new Map<string, number>();
    const legs: number[] = [];
    for (let i = 0; i < n; i++) {
      const input = batch(owed, extra);
      const split = splitBatch(input);
      for (const l of split) {
        const usd = (l.shareBps / 10_000) * 4.4;
        got.set(l.token, (got.get(l.token) ?? 0) + usd);
        legs.push(usd);
      }
      owed = owedAfter(input, split, owed);
    }
    return { got, legs, owed };
  };

  it("the tokens a batch left out go first in the next one", () => {
    const first = splitBatch(batch(new Map()));
    expect(first.map((l) => l.token)).toEqual(["AAVE", "UNI"]);
    const owed = owedAfter(batch(new Map()), first, new Map());
    // Each token left out is owed its share by weight; the two bought got more than theirs and are owed nothing.
    expect([...owed.keys()]).toEqual(["LINK", "ENA", "ONDO", "LIT", "FT"]);
    expect(owed.get("LINK")).toBeCloseTo(0.145 * 4.4, 10);
    expect(splitBatch(batch(owed)).map((l) => l.token)).toEqual(["LINK", "ENA", "ONDO"]);
  });

  it("buys every token within a few batches, never a leg below the floor, and over many batches by the weights", () => {
    const short = run(6);
    expect([...short.got.keys()].sort()).toEqual(issue.map((i) => i.token).sort());
    const long = run(400);
    for (const usd of long.legs) expect(usd).toBeGreaterThanOrEqual(1.2);
    const total = 400 * 4.4;
    for (const i of issue) expect(long.got.get(i.token)! / total, i.token).toBeCloseTo(i.weightBps / 10_000, 2);
  });

  it("without catch-up memory the same tokens are bought every time (what the owed map fixes)", () => {
    const tokens = new Set<string>();
    for (let n = 0; n < 6; n++) for (const l of splitBatch(batch(new Map()))) tokens.add(l.token);
    expect([...tokens]).toEqual(["AAVE", "UNI"]);
  });

  it("owes nothing when the batch buys every token by its weight, and the split stays exactly by weight", () => {
    const input = batch(new Map(), { batchUsd: 100 });
    const legs = splitBatch(input);
    expect(legs).toHaveLength(7);
    expect(owedAfter(input, legs, new Map())).toEqual(new Map());
    expect(legs.map((l) => l.shareBps)).toEqual(issue.map((i) => i.weightBps));
  });

  it("with fewer tokens per batch than the basket holds, only those are owed: the others were never going to be bought", () => {
    const input = batch(new Map(), { maxAssets: 3 });
    const legs = splitBatch(input);
    expect(legs.map((l) => l.token)).toEqual(["AAVE", "UNI"]);
    expect([...owedAfter(input, legs, new Map()).keys()]).toEqual(["LINK"]);
  });

  it("is only for catch-up off: a catch-up speed remembers through what is held", () => {
    const input = batch(new Map([["FT", 50]]), { catchUpBps: 3_000 });
    expect(owedAfter(input, splitBatch(input), new Map([["FT", 50]]))).toEqual(new Map());
    // And the owed map changes nothing in its split.
    expect(splitBatch(input)).toEqual(splitBatch({ ...input, owedUsd: null }));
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
