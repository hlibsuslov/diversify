/**
 * The basket editor's weights: the sum is always 100%. A weight the user sets is pinned and the free rows make room for
 * it, so a split typed row by row stays as typed. Weights are bps: 4000 is 40%.
 */
import { CASH } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  addAlternative,
  addRow,
  allocated,
  distribute,
  equalWeights,
  isComplete,
  listedOn,
  listedTokens,
  removeAlternative,
  removeRow,
  replaceToken,
  rowKey,
  setWeight,
  splitEqually,
  TOTAL,
  togglePin,
  type WeightRow,
} from "../src/features/baskets/weight-math.ts";

const rowsOf = (...bps: number[]): WeightRow[] => bps.map((b, i) => ({ token: `0xtoken${i}`, bps: b, pinned: 0 }));
const bpsOf = (rows: readonly WeightRow[]) => rows.map((r) => r.bps);
const pinsOf = (rows: readonly WeightRow[]) => rows.map((r) => r.pinned > 0);

describe("setting a weight", () => {
  it("40 / 30 / 20 / 10 from 25 / 25 / 25 / 25: every typed weight stays, the free rows make room", () => {
    let rows = rowsOf(...equalWeights(4));
    rows = setWeight(rows, 0, 4000);
    expect(bpsOf(rows)).toEqual([4000, 2000, 2000, 2000]);
    rows = setWeight(rows, 1, 3000);
    expect(bpsOf(rows)).toEqual([4000, 3000, 1500, 1500]);
    rows = setWeight(rows, 2, 2000);
    expect(bpsOf(rows)).toEqual([4000, 3000, 2000, 1000]);
    expect(pinsOf(rows)).toEqual([true, true, true, false]);
    expect(isComplete(rows)).toBe(true);
  });

  it("keeps the free rows in proportion", () => {
    expect(bpsOf(setWeight(rowsOf(5000, 3000, 2000), 0, 6000))).toEqual([6000, 2400, 1600]);
  });

  it("when every other row is pinned, the one pinned longest ago gives way and is unpinned", () => {
    let rows = rowsOf(2500, 2500, 2500, 2500);
    rows = setWeight(rows, 0, 4000);
    rows = setWeight(rows, 1, 3000);
    rows = setWeight(rows, 2, 2000);
    rows = setWeight(rows, 3, 1500);
    // Row 3 was free; now everything else is pinned, so row 0 (pinned first) takes the 5%.
    expect(bpsOf(rows)).toEqual([3500, 3000, 2000, 1500]);
    expect(pinsOf(rows)).toEqual([false, true, true, true]);
  });

  it("when the free rows can't make enough room, older pins give way one at a time", () => {
    let rows = rowsOf(2500, 2500, 2500, 2500);
    rows = setWeight(rows, 0, 3000);
    rows = setWeight(rows, 1, 3000);
    // 80% for row 3: free row 2 goes to 0, then row 0 (pinned first) gives all it has, then row 1 the last 10%.
    rows = setWeight(rows, 3, 8000);
    expect(allocated(rows)).toBe(TOTAL);
    expect(bpsOf(rows)).toEqual([0, 2000, 0, 8000]);
    expect(pinsOf(rows)).toEqual([false, false, false, true]);
    expect(isComplete(rows)).toBe(false);
  });

  it("caps a weight at 100% and rounds it to whole bps", () => {
    expect(bpsOf(setWeight(rowsOf(5000, 5000), 0, 15_000))).toEqual([10_000, 0]);
    expect(bpsOf(setWeight(rowsOf(5000, 5000), 0, 3333.6))).toEqual([3334, 6666]);
  });

  it("a single row is always 100%", () => {
    expect(bpsOf(setWeight(rowsOf(10_000), 0, 4000))).toEqual([10_000]);
  });

  it("free rows at 0 share the room equally", () => {
    expect(bpsOf(setWeight(rowsOf(10_000, 0, 0), 0, 4000))).toEqual([4000, 3000, 3000]);
  });
});

describe("pins", () => {
  it("a pin can be set and taken off by hand", () => {
    const rows = togglePin(rowsOf(5000, 3000, 2000), 1);
    expect(pinsOf(rows)).toEqual([false, true, false]);
    expect(bpsOf(setWeight(rows, 0, 6000))).toEqual([6000, 3000, 1000]);
    expect(pinsOf(togglePin(rows, 1))).toEqual([false, false, false]);
  });

  it("Split equally takes every pin off", () => {
    const rows = splitEqually(setWeight(rowsOf(5000, 5000, 0), 0, 7000));
    expect(bpsOf(rows)).toEqual([3334, 3333, 3333]);
    expect(pinsOf(rows)).toEqual([false, false, false]);
  });
});

describe("adding and removing rows", () => {
  it("a new token gets an equal share of the new total, from the free rows", () => {
    expect(bpsOf(addRow(rowsOf(5000, 5000), "0xnew"))).toEqual([3334, 3333, 3333]);
    // A pinned row keeps its share.
    const pinned = setWeight(rowsOf(5000, 5000), 0, 6000);
    expect(bpsOf(addRow(pinned, "0xnew"))).toEqual([6000, 667, 3333]);
  });

  it("a stablecoin share starts at 10%", () => {
    const rows = addRow(rowsOf(5000, 5000), CASH);
    expect(bpsOf(rows)).toEqual([4500, 4500, 1000]);
  });

  it("a removed row's share goes to the free rows in proportion", () => {
    const rows = setWeight(rowsOf(2500, 2500, 2500, 2500), 0, 4000);
    expect(bpsOf(removeRow(rows, 3))).toEqual([4000, 3000, 3000]);
  });

  it("when every row left is pinned, the oldest pin takes the removed share", () => {
    let rows = rowsOf(2500, 2500, 5000);
    rows = setWeight(rows, 0, 2000);
    rows = setWeight(rows, 1, 3000);
    expect(bpsOf(removeRow(rows, 2))).toEqual([7000, 3000]);
  });

  it("the sum stays 100% through any mix of edits", () => {
    let rows = rowsOf(...equalWeights(3));
    rows = addRow(rows, "0xa");
    rows = setWeight(rows, 2, 1234);
    rows = addRow(rows, CASH);
    rows = setWeight(rows, 4, 2500);
    rows = removeRow(rows, 0);
    rows = setWeight(rows, 1, 9999);
    expect(allocated(rows)).toBe(TOTAL);
  });
});

describe("distribute", () => {
  it("splits in proportion with the largest remainder, and equally when every value is 0", () => {
    expect(distribute([1, 1, 1], 100)).toEqual([34, 33, 33]);
    expect(distribute([0, 0], 7)).toEqual([4, 3]);
    expect(distribute([2, 0, 1], 0)).toEqual([0, 0, 0]);
  });
});

describe("alternatives of a row (a logical basket)", () => {
  const A1 = "0xalt1";
  const A2 = "0xalt2";

  it("adds one to a row, never twice and never a token the basket already lists", () => {
    let rows = rowsOf(6000, 4000);
    rows = addAlternative(rows, 0, A1)!;
    expect(rows[0]!.alternatives).toEqual([A1]);
    expect(addAlternative(rows, 0, A1.toUpperCase())).toBeNull(); // the same token, whatever its case
    expect(addAlternative(rows, 1, A1)).toBeNull(); // listed under another row
    expect(addAlternative(rows, 0, rows[1]!.token)).toBeNull(); // an item of the basket
    expect(listedTokens(rows)).toEqual(["0xtoken0", A1, "0xtoken1"]);
  });

  it("is refused for the stablecoin share, a row without a token, and a row that holds the most it may", () => {
    const rows: WeightRow[] = [
      { token: CASH, bps: 5000, pinned: 0 },
      { token: "", bps: 5000, pinned: 0 },
    ];
    expect(addAlternative(rows, 0, A1)).toBeNull();
    expect(addAlternative(rows, 1, A1)).toBeNull();
    let full = rowsOf(10_000);
    for (let n = 0; n < 5; n++) full = addAlternative(full, 0, `0xalt${n}`)!;
    expect(addAlternative(full, 0, "0xmore")).toBeNull();
  });

  it("removes one, and leaves the row without the field when none is left", () => {
    let rows = addAlternative(addAlternative(rowsOf(10_000), 0, A1)!, 0, A2)!;
    rows = removeAlternative(rows, 0, A1);
    expect(rows[0]!.alternatives).toEqual([A2]);
    rows = removeAlternative(rows, 0, A2);
    expect("alternatives" in rows[0]!).toBe(false);
  });

  it("keeps them through weight changes, new rows and removed rows", () => {
    let rows = addAlternative(rowsOf(5000, 5000), 0, A1)!;
    rows = setWeight(rows, 0, 7000);
    rows = addRow(rows, "0xnew");
    expect(rows[0]!.alternatives).toEqual([A1]);
    rows = splitEqually(rows);
    expect(rows[0]!.alternatives).toEqual([A1]);
    rows = removeRow(rows, 2);
    expect(rows[0]!.alternatives).toEqual([A1]);
  });

  it("a row whose token is replaced by one of its own alternatives lists it once, as the item", () => {
    const rows = addAlternative(addAlternative(rowsOf(10_000), 0, A1)!, 0, A2)!;
    const next = replaceToken(rows, 0, A1);
    expect(next[0]).toMatchObject({ token: A1, alternatives: [A2] });
    expect(new Set(listedTokens(next)).size).toBe(listedTokens(next).length);
  });
});

describe("rows on other chains", () => {
  const A = "0xa000000000000000000000000000000000000001";
  const B = "0xb000000000000000000000000000000000000002";

  it("a new row can name its chain, and keeps it through weight changes", () => {
    let rows = addRow(rowsOf(10_000), A, "solana");
    expect(rows[1]).toMatchObject({ token: A, chain: "solana" });
    rows = setWeight(rows, 0, 7000);
    expect(rows[1]).toMatchObject({ chain: "solana", bps: 3000 });
    expect("chain" in addRow(rowsOf(10_000), A)[1]!).toBe(false);
  });

  it("a row is its address and its chain", () => {
    expect(rowKey({ token: A })).toBe(A);
    expect(rowKey({ token: A, chain: "bsc" })).toBe(`bsc:${A}`);
  });

  it("lists the tokens of one chain, the basket's own with undefined", () => {
    const rows: WeightRow[] = [
      { token: A, bps: 4000, pinned: 0 },
      { token: B, bps: 3000, pinned: 0, chain: "solana", alternatives: ["0xalt"] },
      { token: A, bps: 3000, pinned: 0, chain: "bsc" },
    ];
    expect(listedOn(rows, undefined)).toEqual([A]);
    expect(listedOn(rows, "solana")).toEqual([B, "0xalt"]);
    expect(listedOn(rows, "bsc")).toEqual([A]);
    expect(listedTokens(rows)).toHaveLength(4);
  });

  it("an alternative is refused only against what its own chain lists", () => {
    const rows: WeightRow[] = [
      { token: A, bps: 5000, pinned: 0 },
      { token: B, bps: 5000, pinned: 0, chain: "solana" },
    ];
    // B on the basket's own chain is another token than B on Solana.
    expect(addAlternative(rows, 0, B)).not.toBeNull();
    expect(addAlternative(rows, 1, A)).not.toBeNull();
    expect(addAlternative(rows, 1, B)).toBeNull();
    expect(addAlternative(rows, 0, A)).toBeNull();
  });

  it("changing a row's token keeps its chain", () => {
    const rows: WeightRow[] = [{ token: A, bps: 10_000, pinned: 0, chain: "solana" }];
    expect(replaceToken(rows, 0, B)[0]).toMatchObject({ token: B, chain: "solana" });
  });
});
