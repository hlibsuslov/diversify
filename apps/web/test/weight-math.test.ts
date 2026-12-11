/**
 * The basket editor's weights (issue #27): an edit changes only its own row, and the sum comes back to 100% only
 * through the buttons. Weights are bps: 4000 is 40%.
 */
import { CASH } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  addRow,
  equalWeights,
  fillRest,
  isComplete,
  keepRestInCash,
  remainder,
  removeRow,
  scaleTo100,
  setWeight,
  splitEqually,
  TOTAL,
  type WeightRow,
} from "../src/features/baskets/weight-math.ts";

const rowsOf = (...bps: number[]): WeightRow[] => bps.map((b, i) => ({ token: `0xtoken${i}`, bps: b, edited: 0 }));
const bpsOf = (rows: readonly WeightRow[]) => rows.map((r) => r.bps);

describe("an edit changes only its own row", () => {
  it("40 / 30 / 20 / 10 from 25 / 25 / 25 / 25 stays as typed", () => {
    let rows = rowsOf(...equalWeights(4));
    rows = setWeight(rows, 0, 4000);
    // The other rows do not move: the editor says "Over by 15%" instead.
    expect(bpsOf(rows)).toEqual([4000, 2500, 2500, 2500]);
    expect(remainder(rows)).toBe(-1500);
    expect(isComplete(rows)).toBe(false);
    rows = setWeight(rows, 1, 3000);
    rows = setWeight(rows, 2, 2000);
    rows = setWeight(rows, 3, 1000);
    expect(bpsOf(rows)).toEqual([4000, 3000, 2000, 1000]);
    expect(remainder(rows)).toBe(0);
    expect(isComplete(rows)).toBe(true);
  });

  it("setting a row again does not move the one set before it (the sequence from the issue)", () => {
    let rows = rowsOf(...equalWeights(4));
    rows = setWeight(rows, 0, 4000);
    rows = setWeight(rows, 1, 3000);
    rows = setWeight(rows, 0, 4000);
    expect(bpsOf(rows)).toEqual([4000, 3000, 2500, 2500]);
  });

  it("rounds to whole bps and keeps a row between 0% and 100%", () => {
    const rows = rowsOf(5000, 5000);
    expect(bpsOf(setWeight(rows, 0, 3333.4))).toEqual([3333, 5000]);
    expect(bpsOf(setWeight(rows, 0, 15_000))).toEqual([TOTAL, 5000]);
    expect(bpsOf(setWeight(rows, 0, -10))).toEqual([0, 5000]);
    expect(bpsOf(setWeight(rows, 0, Number.NaN))).toEqual([0, 5000]);
  });

  it("marks the row as set by hand, the latest edit last", () => {
    let rows = rowsOf(5000, 5000, 0);
    rows = setWeight(rows, 2, 1000);
    rows = setWeight(rows, 0, 4000);
    expect(rows.map((r) => r.edited)).toEqual([2, 0, 1]);
  });
});

describe("3 × 33.33%", () => {
  it("Fill the rest puts the missing 0.01% on one row: the one set last", () => {
    let rows = rowsOf(0, 0, 0);
    rows = setWeight(rows, 0, 3333);
    rows = setWeight(rows, 1, 3333);
    rows = setWeight(rows, 2, 3333);
    expect(remainder(rows)).toBe(1);
    expect(bpsOf(fillRest(rows))).toEqual([3333, 3333, 3334]);
    // Set the first row again: now it is the one set last.
    expect(bpsOf(fillRest(setWeight(rows, 0, 3333)))).toEqual([3334, 3333, 3333]);
  });

  it("Split equally adds up to exactly 100% and forgets which rows were set by hand", () => {
    const rows = splitEqually(setWeight(rowsOf(7000, 2000, 1000), 0, 6000));
    expect(bpsOf(rows)).toEqual([3334, 3333, 3333]);
    expect(rows.every((r) => r.edited === 0)).toBe(true);
    expect(isComplete(rows)).toBe(true);
  });
});

describe("adding and removing a token", () => {
  it("a removed token's share becomes what is left, and a new token takes it", () => {
    let rows = removeRow(rowsOf(4000, 3000, 2000, 1000), 1);
    expect(bpsOf(rows)).toEqual([4000, 2000, 1000]);
    expect(remainder(rows)).toBe(3000);
    rows = addRow(rows, "");
    expect(bpsOf(rows)).toEqual([4000, 2000, 1000, 3000]);
    expect(rows[3]).toEqual({ token: "", bps: 3000, edited: 0 });
    expect(isComplete(rows)).toBe(true);
  });

  it("a new token starts empty when nothing is left, and the basket cannot be saved until it has a share", () => {
    const rows = addRow(rowsOf(6000, 4000), "");
    expect(bpsOf(rows)).toEqual([6000, 4000, 0]);
    expect(remainder(rows)).toBe(0);
    expect(isComplete(rows)).toBe(false);
  });

  it("a new token starts empty when the rows are over 100%", () => {
    expect(bpsOf(addRow(rowsOf(7000, 4000), ""))).toEqual([7000, 4000, 0]);
  });
});

describe("Fill the rest", () => {
  it("splits what is left equally among the rows not set by hand", () => {
    let rows = setWeight(rowsOf(0, 0, 0, 0), 0, 4000);
    rows = fillRest(rows);
    expect(bpsOf(rows)).toEqual([4000, 2000, 2000, 2000]);
    expect(isComplete(rows)).toBe(true);
  });

  it("adds to the untouched rows' current shares, indivisible bps to the first of them", () => {
    const rows = setWeight(rowsOf(2500, 2500, 2500, 2500), 0, 1500);
    expect(bpsOf(fillRest(rows))).toEqual([1500, 2834, 2833, 2833]);
  });

  it("when every row was set by hand, gives what is left to the row set last", () => {
    let rows = rowsOf(0, 0, 0, 0);
    rows = setWeight(rows, 3, 1000);
    rows = setWeight(rows, 0, 4000);
    rows = setWeight(rows, 2, 2000);
    rows = setWeight(rows, 1, 2000);
    expect(bpsOf(fillRest(rows))).toEqual([4000, 3000, 2000, 1000]);
  });

  it("does nothing when nothing is left or the rows are over", () => {
    expect(bpsOf(fillRest(rowsOf(5000, 5000)))).toEqual([5000, 5000]);
    expect(bpsOf(fillRest(rowsOf(7000, 5000)))).toEqual([7000, 5000]);
  });
});

describe("Scale to 100%", () => {
  it("scales an over-allocated basket down in proportion", () => {
    const rows = scaleTo100(rowsOf(7000, 5000));
    expect(bpsOf(rows)).toEqual([5833, 4167]);
    expect(isComplete(rows)).toBe(true);
  });

  it("scales an under-allocated basket up in proportion, an empty row staying empty", () => {
    expect(bpsOf(scaleTo100(rowsOf(4000, 2000, 0)))).toEqual([6667, 3333, 0]);
  });

  it("keeps a tiny share above 0 and still adds up to 100%", () => {
    const rows = scaleTo100(rowsOf(10_000, 10_000, 1));
    expect(rows.every((r) => r.bps >= 1)).toBe(true);
    expect(remainder(rows)).toBe(0);
  });

  it("splits equally when every row is empty", () => {
    expect(bpsOf(scaleTo100(rowsOf(0, 0, 0)))).toEqual([3334, 3333, 3333]);
  });

  it("keeps which rows were set by hand", () => {
    const rows = scaleTo100(setWeight(rowsOf(5000, 5000), 0, 7000));
    expect(rows.map((r) => r.edited)).toEqual([1, 0]);
  });
});

describe("the stablecoin row", () => {
  const withCash = (bps: number[], cash: number): WeightRow[] => [...rowsOf(...bps), { token: CASH, bps: cash, edited: 0 }];

  it("Keep the rest in stablecoins adds a stablecoin row with what is left", () => {
    const rows = keepRestInCash(setWeight(rowsOf(5000, 5000), 1, 3000));
    expect(rows).toHaveLength(3);
    expect(rows[2]).toEqual({ token: CASH, bps: 2000, edited: 0 });
    expect(isComplete(rows)).toBe(true);
  });

  it("Keep the rest in stablecoins tops up the stablecoin row the basket has", () => {
    const rows = keepRestInCash(withCash([4000, 3000], 1000));
    expect(bpsOf(rows)).toEqual([4000, 3000, 3000]);
    expect(rows.filter((r) => r.token === CASH)).toHaveLength(1);
  });

  it("Keep the rest in stablecoins does nothing when nothing is left or the rows are over", () => {
    expect(keepRestInCash(rowsOf(5000, 5000))).toHaveLength(2);
    expect(bpsOf(keepRestInCash(withCash([6000, 4000], 1000)))).toEqual([6000, 4000, 1000]);
  });

  it("Fill the rest never fills the stablecoin row, even when it was not set by hand", () => {
    const rows = fillRest(setWeight(withCash([2500, 2500], 0), 0, 4000));
    expect(bpsOf(rows)).toEqual([4000, 6000, 0]);
  });

  it("Fill the rest goes to the token row set last, not to a stablecoin row set after it", () => {
    let rows = withCash([0, 0], 0);
    rows = setWeight(rows, 0, 3000);
    rows = setWeight(rows, 1, 3000);
    rows = setWeight(rows, 2, 1000);
    expect(bpsOf(fillRest(rows))).toEqual([3000, 6000, 1000]);
  });

  it("a stablecoin row added when nothing is left starts empty", () => {
    expect(addRow(rowsOf(5000, 5000), CASH)[2]).toEqual({ token: CASH, bps: 0, edited: 0 });
  });

  it("Split equally counts the stablecoin row like any other, as before", () => {
    expect(bpsOf(splitEqually(withCash([6000, 3000], 1000)))).toEqual([3334, 3333, 3333]);
  });
});
