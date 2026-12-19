/**
 * Tokens picked in the token picker dialog join the basket the way the weight editor adds a row: rows still waiting
 * for a token come first and keep their share, then each new row gets an equal share from the rows not pinned.
 */
import { describe, expect, it } from "vitest";
import { addTokens, roomFor } from "../src/features/baskets/add-tokens.ts";
import { allocated, type WeightRow } from "../src/features/baskets/weight-math.ts";

const row = (token: string, bps: number, pinned = 0): WeightRow => ({ token, bps, pinned });

describe("adding picked tokens to a basket", () => {
  it("fills the rows waiting for a token first, keeping their shares, then adds rows with an equal share", () => {
    // A new basket: two empty rows at 50% each.
    expect(addTokens([row("", 5000), row("", 5000)], ["0xa", "0xb", "0xc"])).toEqual([row("0xa", 3334), row("0xb", 3333), row("0xc", 3333)]);
  });

  it("keeps a pinned share and adds nothing for no tokens", () => {
    const rows = addTokens([row("0xa", 6000, 1), row("0xb", 4000)], ["0xc"]);
    expect(rows).toEqual([row("0xa", 6000, 1), row("0xb", 667), row("0xc", 3333)]);
    expect(allocated(rows)).toBe(10_000);
    expect(addTokens([row("0xa", 10_000)], [])).toEqual([row("0xa", 10_000)]);
  });

  it("tokens found on another chain come with it, in a waiting row or a new one", () => {
    expect(addTokens([row("", 5000), row("0xa", 5000)], ["0xb"], "solana")).toEqual([{ ...row("0xb", 5000), chain: "solana" }, row("0xa", 5000)]);
    const rows = addTokens([row("0xa", 10_000)], ["0xb"], "bsc");
    expect(rows.map((r) => r.chain)).toEqual([undefined, "bsc"]);
    expect(allocated(rows)).toBe(10_000);
  });

  it("fills a row already assigned to the picked network before reassigning another empty row", () => {
    const empty = [row("", 6000, 1), { ...row("", 4000), chain: "solana" as const }];
    const withSolana = addTokens(empty, ["mint"], "solana");
    expect(withSolana).toEqual([empty[0], { ...row("mint", 4000), chain: "solana" }]);
    expect(addTokens(withSolana, ["eth"])).toEqual([row("eth", 6000, 1), { ...row("mint", 4000), chain: "solana" }]);
    expect(addTokens([{ ...row("", 10_000), chain: "solana" }], ["eth"])).toEqual([row("eth", 10_000)]);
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
