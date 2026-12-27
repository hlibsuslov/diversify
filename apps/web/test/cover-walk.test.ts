import { describe, expect, it } from "vitest";
import { cellOf, type CoverState, placeFor, type Spot, walk } from "../src/features/auth/cover-walk.ts";
import { type Place, PLACES, SHEET, WAYS } from "../src/features/auth/mascot-cover-sheet.ts";

const still: CoverState = { touched: false, typed: false, shown: false, wrong: false, opening: false, opened: false };
const FRAME = 1 / 60;

/** Every picture on the way, at 60 pictures a second. */
function pictures(start: Spot, goal: Place): { cells: number[]; seconds: number } {
  const cells = [cellOf(start)];
  let spot = start;
  let n = 0;
  while (!("place" in spot && spot.place === goal)) {
    spot = walk(spot, goal, FRAME);
    if (cells.at(-1) !== cellOf(spot)) cells.push(cellOf(spot));
    if (++n > 600) throw new Error("never arrives");
  }
  return { cells, seconds: n * FRAME };
}

/** Pictures that stand next to each other on some way. */
const beside = new Set(WAYS.flatMap(({ cells }) => cells.slice(1).flatMap((c, i) => [`${cells[i]} ${c}`, `${c} ${cells[i]}`])));
/** Steps between pictures that are not neighbours. */
const jumps = (cells: number[]) => cells.slice(1).filter((c, i) => !beside.has(`${cells[i]} ${c}`));

describe("placeFor", () => {
  it.each<[string, Partial<CoverState>, Place]>([
    ["sleeps on, though the field has the focus", {}, "asleep"],
    ["wakes when the owner turns to the field", { touched: true }, "awake"],
    ["covers its eyes while there is a password, whoever filled it in", { typed: true }, "covered"],
    ["peeks when the password is shown", { touched: true, typed: true, shown: true }, "peek"],
    ["has nothing to peek at in an empty field", { touched: true, shown: true }, "awake"],
    ["is kind about a wrong one, though it is still in the field", { touched: true, typed: true, wrong: true }, "kind"],
    ["waits covered while it opens, also with the password shown", { typed: true, shown: true, opening: true }, "covered"],
    ["waits covered for a passkey", { opening: true }, "covered"],
    ["is found", { typed: true, opened: true, opening: true }, "opened"],
  ])("%s", (_, state, place) => expect(placeFor({ ...still, ...state })).toBe(place));
});

describe("walk", () => {
  it("covers its eyes in 0.35 to 0.45 s", () => {
    const { seconds } = pictures({ place: "awake" }, "covered");
    expect(seconds).toBeGreaterThanOrEqual(0.35);
    expect(seconds).toBeLessThanOrEqual(0.45);
  });

  it("goes from any place to any other without passing over a picture", () => {
    for (const from of Object.keys(PLACES) as Place[])
      for (const to of Object.keys(PLACES) as Place[]) if (from !== "opened") expect(jumps(pictures({ place: from }, to).cells), `${from} > ${to}`).toEqual([]);
  });

  it("turns round where it is", () => {
    const half = walk({ place: "awake" }, "covered", 0.2);
    const { cells } = pictures(half, "awake");
    const way = WAYS.find((w) => w.from === "awake" && w.to === "covered")!.cells;
    expect(cells[0]).toBe(cellOf(half));
    expect(cells).toEqual(way.slice(0, way.indexOf(cells[0]!) + 1).toReversed());
  });

  it("survives a new wish at every picture", () => {
    const wishes: Place[] = ["covered", "awake", "peek", "kind", "covered", "asleep", "opened"];
    for (let every = 1; every < 30; every++) {
      let spot: Spot = { place: "asleep" };
      const cells = [cellOf(spot)];
      for (const wish of wishes)
        for (let i = 0; i < every; i++) {
          spot = walk(spot, wish, FRAME);
          if (cells.at(-1) !== cellOf(spot)) cells.push(cellOf(spot));
        }
      expect(jumps(cells)).toEqual([]);
    }
  });

  it("doesn't shake its head again on the way back to the field", () => {
    const shake = WAYS.find((w) => w.to === "kind")!.cells.slice(1, -1);
    expect(pictures({ place: "kind" }, "covered").cells.filter((c) => shake.includes(c))).toEqual([]);
  });

  it("is simply there where no way leads, and after a long pause", () => {
    expect(walk({ place: "opened" }, "asleep", FRAME)).toEqual({ place: "asleep" });
    expect(walk({ place: "asleep" }, "opened", 60)).toEqual({ place: "opened" });
  });
});

it("every picture of the sheet is on a way", () => {
  expect(new Set(WAYS.flatMap((w) => w.cells)).size).toBe(SHEET.count);
});
