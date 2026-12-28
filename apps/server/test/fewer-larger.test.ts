import { describe, expect, it } from "vitest";
import { owedAfter, splitBatch, type SplitInput } from "../src/engine/allocator.ts";
import { worthFeePct } from "../src/engine/execution-mode.ts";
import { minBuyUsd } from "../src/engine/fees.ts";

// ADR 0024 and 0034: "auto" counts only buys whose network fee is at most a quarter of the fee limit, or at most a cent for a buy of ten
// cents or more within it. A pot that can't make one such buy still buys one token within the whole limit, and the ledger of ADR 0016
// gives every token its turn.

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

describe("the smallest buy worth making", () => {
  it("a quarter of the limit where the fee is over a cent; within the limit and ten cents or more where it is not", () => {
    // Ethereum at $0.029: as ADR 0024 has it.
    expect(worthUsdOf(0.029)).toBeCloseTo(5.8, 6);
    // BNB Smart Chain at $0.0064: the smallest buy within the limit, where a quarter asked for $1.28.
    expect(worthUsdOf(0.0064)).toBeCloseTo(0.32, 6);
    // Solana at $0.00095: ten cents, not the $0.0475 the limit allows, and not the $0.19 of a quarter.
    expect(worthUsdOf(0.00095)).toBeCloseTo(0.1, 6);
    // Where a quarter already allows less than ten cents it still does: nothing is asked for that wasn't before.
    expect(worthUsdOf(0.0001)).toBeCloseTo(0.02, 6);
  });

  it("never less than the fee limit allows, never more than a quarter of it asked for", () => {
    for (const maxFeePct of [0.5, 1, 2, 5, 10])
      for (let fee = 0.0001; fee < 0.1; fee *= 1.13) {
        const worth = worthUsdOf(fee, maxFeePct);
        expect(worth).toBeGreaterThanOrEqual(minBuyUsd(fee, maxFeePct) - 1e-12);
        expect(worth).toBeLessThanOrEqual(minBuyUsd(fee, maxFeePct / 4) + 1e-12);
      }
  });

  // The weights of both live Titans baskets, and the fees of the live buys up to 2026-12-28; limit 2%.
  const TITANS = [1_200, 1_200, 1_100, 1_000, 800, 800, 800, 600, 500, 500, 400, 400, 300, 200, 200];
  it.each([
    { chain: "BNB Smart Chain", feeUsd: 0.0064, usd: 5, was: 3, now: 8 },
    { chain: "BNB Smart Chain", feeUsd: 0.0064, usd: 10, was: 6, now: 12 },
    { chain: "Solana", feeUsd: 0.00095, usd: 5, was: 12, now: 15 },
    { chain: "Solana", feeUsd: 0.00095, usd: 1, was: 4, now: 7 },
    { chain: "Ethereum", feeUsd: 0.029, usd: 5, was: 1, now: 1 },
    { chain: "Ethereum", feeUsd: 0.029, usd: 10, was: 1, now: 1 },
  ])("$$usd into the 15 titans on $chain: $now tokens where a quarter alone gave $was", ({ feeUsd, usd, was, now }) => {
    const i = auto({ items: items(TITANS), batchUsd: usd, minLegUsd: minBuyUsd(feeUsd, LIMIT_PCT) });
    expect(splitBatch({ ...i, worth: { minLegUsd: minBuyUsd(feeUsd, LIMIT_PCT / 4) } }).length).toBe(was);
    expect(splitBatch({ ...i, worth: { minLegUsd: worthUsdOf(feeUsd) } }).length).toBe(now);
  });

  it("a dollar on Solana is no dust: 7 buys of ten cents or more, where the limit alone makes 10 from five cents", () => {
    const i = auto({ items: items(TITANS), batchUsd: 1, minLegUsd: minBuyUsd(0.00095, LIMIT_PCT) });
    expect(splitBatch({ ...i, worth: undefined }).length).toBe(10);
    const worth = { ...i, worth: { minLegUsd: worthUsdOf(0.00095) } };
    for (const usd of usdOf(worth, splitBatch(worth))) expect(usd).toBeGreaterThanOrEqual(0.1);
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
/** The smallest buy worth making at a fee, USD, by the engine's own rule. */
const worthUsdOf = (feeUsd: number, maxFeePct = LIMIT_PCT) =>
  minBuyUsd(feeUsd, (fee) => worthFeePct({ executionMode: "adaptive", maxAssetsPerBuy: "auto", maxFeePct }, fee));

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
    ...(thrifty ? { worth: { minLegUsd: worthUsdOf(lane.feeUsd) } } : {}),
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
    if (thrifty) expect(usd >= worthUsdOf(lane.feeUsd) - 1e-9 || legs.length === 1).toBe(true);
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
  const buyUsd = Math.max(worthUsdOf(lane.feeUsd), lane.largestPot);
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
  it("$10 a day into 55 equal tokens for 180 days: a fee of a cent or less no longer keeps a token out, and every token is bought within its lane's round", () => {
    const before = run(1, 55, 10, 180, false, false);
    const after = run(1, 55, 10, 180, false, true);
    console.info(
      `fewer-larger $10 x 55: fees ${before.feePct.toFixed(2)}% -> ${after.feePct.toFixed(2)}%, buys a month ${Math.round(before.buys / 6)} -> ${Math.round(after.buys / 6)}, longest without a buy ${after.lanes.map((l) => l.longest).join(" / ")} days (before ${before.lanes.map((l) => l.longest).join(" / ")})`,
    );
    // By the quarter alone (ADR 0024) this basket paid 0.63% and BNB Smart Chain bought 2 of its 17 a day: $0.04 a day saved.
    expect(after.feePct).toBeLessThan(1.05);
    expect(after.buys).toBe(before.buys);
    for (const lane of after.lanes) for (const { token } of lane.list) expect(lane.bought.get(token) ?? 0, token).toBeGreaterThan(0);
    // Solana buys its 27 every day; BNB Smart Chain 10 of 17; Ethereum, whose fee is over a cent, 1 of 11. A round is not always in the
    // same order (one weight is a basis point larger), so a token can wait nearly two.
    expect(after.lanes.map((l) => l.longest)).toEqual([1, 3, 20]);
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

// With a catch-up speed there is no ledger: the holdings are the memory, and the heavy tokens of a pot that makes one buy worth making
// would take it every time. So the count of ADR 0024 is for catch-up off only; with catch-up "auto" counts as ADR 0016 has it.
describe("with a catch-up speed the count is ADR 0016's", () => {
  /** Daily batches into one lane; `drift` moves each token's price a little every day. */
  function year(o: { weights: number[]; catchUpBps: number; worth: boolean; usd: number; feeUsd: number; days?: number; drift?: () => number }) {
    const list = items(o.weights);
    const min = minBuyUsd(o.feeUsd, LIMIT_PCT);
    const held = new Map<string, number>();
    const boughtOn = new Map<string, number>();
    let owed = new Map<string, number>();
    const picks: string[] = [];
    for (let d = 0; d < (o.days ?? 365); d++) {
      if (o.drift) for (const [t, usd] of held) held.set(t, usd * o.drift());
      const i: SplitInput = {
        items: list,
        catchUpBps: o.catchUpBps,
        holdingsUsd: o.catchUpBps > 0 ? held : null,
        batchUsd: o.usd,
        maxAssets: "auto",
        minLegUsd: min,
        owedUsd: o.catchUpBps > 0 ? undefined : owed,
        ...(o.worth ? { worth: { minLegUsd: worthUsdOf(o.feeUsd) } } : {}),
      };
      const legs = splitBatch(i);
      picks.push(legs.map((l) => `${l.token}:${l.shareBps}`).join());
      for (const l of legs) {
        held.set(l.token, (held.get(l.token) ?? 0) + (l.shareBps / 10_000) * o.usd);
        boughtOn.set(l.token, d);
      }
      if (o.catchUpBps === 0) owed = owedAfter(i, legs, owed);
    }
    const total = [...held.values()].reduce((a, b) => a + b, 0);
    return { picks, share: (t: string) => (held.get(t) ?? 0) / total, never: list.filter((x) => !boughtOn.has(x.token)).map((x) => x.token), owed };
  }
  const ETH = 0.0288;

  it.each([1_000, 3_000, 10_000])("80% / 20%, 10 dollars a batch on Ethereum, catch-up %i: the light token holds its weight after a year", (catchUpBps) => {
    const now = year({ weights: [8_000, 2_000], catchUpBps, worth: true, usd: 10, feeUsd: ETH });
    expect(now.share("T1")).toBeGreaterThan(0.19);
    expect(now.picks).toEqual(year({ weights: [8_000, 2_000], catchUpBps, worth: false, usd: 10, feeUsd: ETH }).picks);
  });

  it("any weights down to 1%, any catch-up speed, any deposit, prices that move: the batches are those of ADR 0016", () => {
    let checked = 0;
    let thin = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const r = rng(seed * 104_729);
      const n = 2 + Math.floor(r() * 12);
      // One token at 1%, the others anywhere up to 40 times it.
      const raw = Array.from({ length: n - 1 }, () => 1 + r() * 39);
      const rest = raw.reduce((a, b) => a + b, 0);
      const weights = [100, ...raw.map((w) => Math.floor((w / rest) * 9_900))];
      weights[1]! += 10_000 - weights.reduce((a, b) => a + b, 0);
      const catchUpBps = [3_000, 10_000, 1_000, 100 + Math.floor(r() * 9_900)][seed % 4]!;
      const usd = [2, 5, 10, 25, 50, 100][Math.floor(r() * 6)]!;
      const feeUsd = LANES[seed % 3]!.feeUsd;
      const moves = () => {
        const p = rng(seed * 31);
        return () => 1 + (p() - 0.5) * 0.08;
      };
      const what = `seed ${seed}: ${n} tokens, catch-up ${catchUpBps}, $${usd}, fee $${feeUsd}`;
      const now = year({ weights, catchUpBps, worth: true, usd, feeUsd, drift: moves() });
      const was = year({ weights, catchUpBps, worth: false, usd, feeUsd, drift: moves() });
      expect(now.picks, what).toEqual(was.picks);
      // ADR 0016 itself, with no ledger, can leave a light token out where its share stays under the smallest buy and the catch-up is
      // gentle: counted here, not changed here, and not made worse.
      expect(now.never, what).toEqual(was.never);
      if (was.never.length > 0) thin++;
      checked++;
    }
    expect(checked).toBe(80);
    console.info(`fewer-larger catch-up: in ${thin} of 80 runs ADR 0016 itself leaves a token out for a year`);
  });

  it("catch-up off, weights down to 1%: the ledger gives the 1% token its turn, and it is never owed two buys", () => {
    let worst = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed * 15_485_863);
      const n = 2 + Math.floor(r() * 12);
      const raw = Array.from({ length: n - 1 }, () => 1 + r() * 39);
      const rest = raw.reduce((a, b) => a + b, 0);
      const weights = [100, ...raw.map((w) => Math.floor((w / rest) * 9_900))];
      weights[1]! += 10_000 - weights.reduce((a, b) => a + b, 0);
      const usd = [2, 5, 10, 25, 50, 100][Math.floor(r() * 6)]!;
      const feeUsd = LANES[seed % 3]!.feeUsd;
      const worthUsd = worthUsdOf(feeUsd);
      // Long enough for the 1% token's share to add up to three buys worth making (or three pots).
      const days = Math.max(365, Math.ceil((3 * Math.max(worthUsd, usd)) / (usd * 0.01)) + 1);
      const what = `seed ${seed}: ${n} tokens, $${usd}, fee $${feeUsd}, ${days} days`;
      if (usd < minBuyUsd(feeUsd, LIMIT_PCT)) continue;
      const out = year({ weights, catchUpBps: 0, worth: true, usd, feeUsd, days });
      expect(out.never, what).toEqual([]);
      const most = Math.max(...out.owed.values()) / Math.max(worthUsd, usd);
      expect(most, what).toBeLessThan(2);
      worst = Math.max(worst, most);
    }
    console.info(`fewer-larger weights down to 1%: most owed ${worst.toFixed(2)} buys`);
  });
});
