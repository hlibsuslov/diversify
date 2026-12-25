import { describe, expect, it } from "vitest";
import { owedAfter, splitBatch, type SplitInput } from "../src/engine/allocator.ts";
import { minBuyUsd } from "../src/engine/fees.ts";

// ADR 0024: "auto" counts only buys whose network fee is at most a quarter of the fee limit. A pot that can't make one such buy still buys
// one token within the whole limit, and the ledger of ADR 0016 gives every token its turn.

const items = (weights: number[]) => weights.map((weightBps, i) => ({ token: `T${i}`, weightBps }));
const equal = (n: number) => {
  const weights = Array.from({ length: n }, () => Math.floor(10_000 / n));
  weights[0]! += 10_000 - weights.reduce((a, b) => a + b, 0);
  return weights;
};
const auto = (over: Partial<SplitInput>): SplitInput => ({
  items: items(equal(20)),
  catchUpBps: 0,
  holdingsUsd: null,
  batchUsd: 10,
  maxAssets: "auto",
  minLegUsd: 0.305,
  worth: { minLegUsd: 1.22 },
  owedUsd: new Map(),
  ...over,
});
const usdOf = (i: SplitInput, legs: ReturnType<typeof splitBatch>) => legs.map((l) => (l.shareBps / 10_000) * i.batchUsd!);

describe("a buy worth making", () => {
  it("$10 over 20 tokens, a buy at a quarter of the limit is $1.22: 8 tokens, not 20", () => {
    const i = auto({});
    expect(splitBatch({ ...i, worth: undefined }).length).toBe(20);
    const legs = splitBatch(i);
    expect(legs.length).toBe(8);
    for (const usd of usdOf(i, legs)) expect(usd).toBeGreaterThanOrEqual(1.22);
  });

  it("a pot between the smallest buy and one worth making buys one token with all of it", () => {
    const i = auto({ batchUsd: 1 });
    expect(splitBatch({ ...i, worth: undefined }).length).toBe(3);
    expect(splitBatch(i).map((l) => l.shareBps)).toEqual([10_000]);
  });

  it("a pot below the smallest buy still buys nothing, and one that pays for every token buys every token", () => {
    expect(splitBatch(auto({ batchUsd: 0.3 }))).toEqual([]);
    expect(splitBatch(auto({ batchUsd: 25 })).length).toBe(20);
  });

  it('"all" and a number are not counted this way', () => {
    expect(splitBatch(auto({ maxAssets: 12 })).length).toBe(8); // the scheduler never names `worth` for them
    expect(splitBatch(auto({ maxAssets: 12, worth: undefined })).length).toBe(12);
    const held = splitBatch(auto({ maxAssets: "all", hold: true }));
    expect(held.length).toBe(20);
    expect(held.every((l) => !l.small)).toBe(true);
  });

  it("the tokens left out go first next time", () => {
    const first = auto({});
    const legs = splitBatch(first);
    const owed = owedAfter(first, legs, new Map());
    const second = splitBatch(auto({ owedUsd: owed }));
    const again = second.filter((l) => legs.some((b) => b.token === l.token));
    expect(again).toEqual([]);
  });

  it("a token whose route asks for more is counted by its own figure", () => {
    const need = (alone: number) => ({ router: null, feeRatio: 1, alone, opening: alone, after: alone });
    const dear = new Map([["T0", need(0.9)]]);
    const i = auto({ needs: dear, worth: { minLegUsd: 1.22, needs: new Map([["T0", need(3.6)]]) } });
    const legs = splitBatch(i);
    // Eight legs of $1.25 would leave T0 under its own $3.60: it is left out, and seven others share the batch.
    expect(legs.some((l) => l.token === "T0")).toBe(false);
    expect(legs.length).toBe(7);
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

/**
 * Three lanes of one basket. A buy's network fee, USD: scenarios.md section 1 (2026-12-24: Solana $0.00085, BNB Smart Chain $0.0061,
 * Ethereum $0.0288 at the stub's fees). A deposit is split by the lanes' weights, and each lane buys with its own ledger.
 */
const LANES = [
  { name: "solana", feeUsd: 0.00085 },
  { name: "bsc", feeUsd: 0.0061 },
  { name: "ethereum", feeUsd: 0.0288 },
] as const;
const LIMIT_PCT = 2;
const QUARTER = 4;

interface LaneRun {
  list: { token: string; weightBps: number }[];
  share: number;
  feeUsd: number;
  pot: number;
  owed: Map<string, number>;
  bought: Map<string, number>;
  spent: number;
  buys: number;
  /** Days each token has gone without a buy, and the longest such stretch. */
  since: Map<string, number>;
  stretch: Map<string, number>;
  peakOwed: number;
  longest: number;
  /** The same in units of the time the token's own share needs to add up to one buy worth making (or, on a thin lane, to one pot). */
  longestTurns: number;
  /** The most a token was ever owed, in buys worth making (or pots, when a pot is larger). */
  mostOwed: number;
  largestPot: number;
}

function basket(r: () => number, n: number, skewed: boolean): LaneRun[] {
  const raw = Array.from({ length: n }, () => (skewed ? 1 + r() * 19 : 1));
  const sum = raw.reduce((a, b) => a + b, 0);
  // About half on Solana, a third on BNB Smart Chain, a fifth on Ethereum, as the catalog places a wide basket (27 / 17 / 11 of 55).
  const cut = [Math.round(n * 0.49), Math.round(n * 0.8)];
  return LANES.map((lane, k) => {
    const mine = raw.map((w, i) => ({ w, i })).filter(({ i }) => (k === 0 ? i < cut[0]! : k === 1 ? i >= cut[0]! && i < cut[1]! : i >= cut[1]!));
    const laneSum = mine.reduce((a, b) => a + b.w, 0);
    const weights = mine.map(({ w }) => Math.floor((w / laneSum) * 10_000));
    weights[0]! += 10_000 - weights.reduce((a, b) => a + b, 0);
    return {
      list: mine.map(({ i }, j) => ({ token: `T${i}`, weightBps: weights[j]! })),
      share: laneSum / sum,
      feeUsd: lane.feeUsd,
      pot: 0,
      owed: new Map(),
      bought: new Map(),
      spent: 0,
      buys: 0,
      since: new Map(),
      stretch: new Map(),
      peakOwed: 0,
      longest: 0,
      longestTurns: 0,
      mostOwed: 0,
      largestPot: 0,
    };
  });
}

function day(lane: LaneRun, depositUsd: number, thrifty: boolean): void {
  lane.pot += depositUsd * lane.share;
  const min = minBuyUsd(lane.feeUsd, LIMIT_PCT);
  const i: SplitInput = {
    items: lane.list,
    catchUpBps: 0,
    holdingsUsd: null,
    batchUsd: lane.pot,
    maxAssets: "auto",
    minLegUsd: min,
    owedUsd: lane.owed,
    ...(thrifty ? { worth: { minLegUsd: min * QUARTER } } : {}),
  };
  const legs = splitBatch(i);
  // Nothing that bought before waits now: the pot is held only below one smallest buy.
  expect(legs.length === 0).toBe(lane.pot < min);
  for (const { token } of lane.list) {
    const days = (lane.since.get(token) ?? 0) + 1;
    lane.since.set(token, days);
    lane.stretch.set(token, Math.max(lane.stretch.get(token) ?? 0, days));
  }
  if (legs.length === 0) return;
  expect(legs.reduce((s, l) => s + l.shareBps, 0)).toBe(10_000);
  for (const l of legs) {
    const usd = (l.shareBps / 10_000) * lane.pot;
    // Each buy is worth making, or it is the one buy of a pot that can't make such a one.
    if (thrifty) expect(usd >= min * QUARTER - 1e-9 || legs.length === 1).toBe(true);
    expect(usd).toBeGreaterThanOrEqual(min - 1e-9);
    lane.bought.set(l.token, (lane.bought.get(l.token) ?? 0) + usd);
    lane.since.set(l.token, 0);
  }
  lane.owed = owedAfter(i, legs, lane.owed);
  lane.peakOwed = Math.max(lane.peakOwed, ...lane.owed.values());
  lane.spent += lane.pot;
  lane.buys += legs.length;
  lane.largestPot = Math.max(lane.largestPot, lane.pot);
  lane.pot = 0;
}

/** After the last day: how long each token went without a buy, and how much it was owed, against the size of one buy. */
function measure(lane: LaneRun, depositUsd: number): void {
  const buyUsd = Math.max(minBuyUsd(lane.feeUsd, LIMIT_PCT) * QUARTER, lane.largestPot);
  for (const { token, weightBps } of lane.list) {
    const stretch = lane.stretch.get(token) ?? 0;
    lane.longest = Math.max(lane.longest, stretch);
    lane.longestTurns = Math.max(lane.longestTurns, stretch / (buyUsd / ((weightBps / 10_000) * depositUsd * lane.share)));
  }
  lane.mostOwed = lane.peakOwed / buyUsd;
}

interface Outcome {
  feePct: number;
  buys: number;
  lanes: LaneRun[];
}

function run(seed: number, n: number, depositUsd: number, days: number, skewed: boolean, thrifty: boolean): Outcome {
  const r = rng(seed);
  const lanes = basket(r, n, skewed);
  let deposited = 0;
  for (let d = 0; d < days; d++) {
    // The same deposit, or one that varies by half around it.
    const usd = skewed ? depositUsd * (0.5 + r()) : depositUsd;
    deposited += usd;
    for (const lane of lanes) day(lane, usd, thrifty);
  }
  for (const lane of lanes) {
    measure(lane, depositUsd);
    for (const { token, weightBps } of lane.list) {
      const got = lane.bought.get(token) ?? 0;
      // The ledger is the whole truth of who is ahead and behind.
      expect(Math.abs((weightBps / 10_000) * lane.spent - got - (lane.owed.get(token) ?? 0)), `seed ${seed} ${token}`).toBeLessThan(1e-3 * days);
    }
  }
  const fees = lanes.reduce((s, l) => s + l.buys * l.feeUsd, 0);
  return { feePct: (100 * fees) / deposited, buys: lanes.reduce((s, l) => s + l.buys, 0), lanes };
}

describe("months of deposits into 55 to 60 tokens on three lanes", () => {
  it("$10 a day into 55 equal tokens for 180 days: the fees fall by two fifths and every token is bought within its lane's round", () => {
    const before = run(1, 55, 10, 180, false, false);
    const after = run(1, 55, 10, 180, false, true);
    console.info(
      `fewer-larger $10 x 55: fees ${before.feePct.toFixed(2)}% -> ${after.feePct.toFixed(2)}%, buys a month ${Math.round(before.buys / 6)} -> ${Math.round(after.buys / 6)}, longest without a buy ${after.lanes.map((l) => l.longest).join(" / ")} days (before ${before.lanes.map((l) => l.longest).join(" / ")})`,
    );
    expect(before.feePct).toBeGreaterThan(1);
    expect(after.feePct).toBeLessThan(0.65);
    expect(after.buys).toBeLessThan(before.buys);
    for (const lane of after.lanes) for (const { token } of lane.list) expect(lane.bought.get(token) ?? 0, token).toBeGreaterThan(0);
    // Solana buys its 27 every day; BNB Smart Chain 2 of 17 a day where it bought 10; Ethereum 1 of 11, as it did. A round is not always in
    // the same order (one weight is a basis point larger), so a token can wait nearly two.
    expect(after.lanes.map((l) => l.longest)).toEqual([1, 17, 20]);
    expect(before.lanes.map((l) => l.longest)).toEqual([1, 3, 20]);
  });

  it("any basket of 55 to 60, any weights and deposits, 120 to 360 days: no token is owed more than two buys, and each is bought about as often as its share adds up to one", () => {
    let turns = 0;
    let owed = 0;
    let days = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed * 7919);
      const n = 55 + Math.floor(r() * 6);
      const usd = [2, 5, 10, 25, 50, 100][Math.floor(r() * 6)]!;
      const length = 120 + Math.floor(r() * 241);
      const out = run(seed, n, usd, length, true, true);
      const plain = run(seed, n, usd, length, true, false);
      expect(out.buys, `seed ${seed}`).toBeLessThanOrEqual(plain.buys);
      for (const lane of out.lanes) {
        const what = `seed ${seed}: $${usd} a day into ${n} for ${length} days`;
        // What a token is owed never passes two buys worth making (two pots where a pot is larger).
        expect(lane.mostOwed, what).toBeLessThan(2);
        // It waits no longer than three times what its own share takes to add up to one such buy (and so is bought at all where that fits the run).
        expect(lane.longestTurns, what).toBeLessThan(3);
        turns = Math.max(turns, lane.longestTurns);
        owed = Math.max(owed, lane.mostOwed);
        days = Math.max(days, lane.longest);
      }
    }
    console.info(`fewer-larger any basket: longest without a buy ${days} days, ${turns.toFixed(2)} of its own turn; most owed ${owed.toFixed(2)} buys`);
  });
});
