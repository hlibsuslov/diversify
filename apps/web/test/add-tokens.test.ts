/**
 * Tokens picked in the token picker dialog (issue #28) join the basket the way the weight editor adds a row (issue #27):
 * rows still waiting for a token come first, then each new row takes what is left or starts empty.
 */
import { describe, expect, it } from "vitest";
import { addTokens, roomFor } from "../src/features/baskets/add-tokens.ts";
import type { WeightRow } from "../src/features/baskets/weight-math.ts";

const row = (token: string, bps: number, edited = 0): WeightRow => ({ token, bps, edited });

describe("adding picked tokens to a basket", () => {
  it("fills the rows waiting for a token first, keeping their shares, then adds new rows that start empty", () => {
    // A new basket: two empty rows at 50% each.
    expect(addTokens([row("", 5000), row("", 5000)], ["0xa", "0xb", "0xc"])).toEqual([row("0xa", 5000), row("0xb", 5000), row("0xc", 0)]);
  });

  it("gives the first new row what is left, if anything is", () => {
    expect(addTokens([row("0xa", 6000, 1)], ["0xb", "0xc"])).toEqual([row("0xa", 6000, 1), row("0xb", 4000), row("0xc", 0)]);
    expect(addTokens([row("0xa", 6000)], [])).toEqual([row("0xa", 6000)]);
  });

  it("has room for the free places plus the rows still waiting for a token", () => {
    expect(roomFor([row("", 5000), row("", 5000)], 20)).toBe(20);
    expect(roomFor([row("0xa", 5000), row("cash", 5000)], 20)).toBe(18);
    expect(
      roomFor(
        Array.from({ length: 20 }, (_, i) => row(`0x${i}`, 500)),
        20,
      ),
    ).toBe(0);
  });
});
