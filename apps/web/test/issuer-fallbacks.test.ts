/** Which other issuers' tokens the basket editor offers in one click as a row's fallback. */
import { expect, it } from "vitest";
import { fallbackOptions } from "../src/lib/stocks.ts";

const rep = (symbol: string, provider: string, liquidityUsd: number, over: object = {}) => ({
  chain: "solana",
  address: symbol,
  symbol,
  provider,
  halted: false,
  liquidityUsd,
  tradability: null,
  ...over,
});

it("never an issuer the owner picks, however deep its pool (ADR 0027); the others as before", () => {
  const reps = [
    rep("TSLA", "backpack", 9_000_000),
    rep("TSLAx", "xstocks", 2_000_000),
    rep("TSLAon", "ondo", 3_000_000),
    rep("TSLAb", "bstocks", 1, { chain: "bsc" }),
  ];
  expect(fallbackOptions(reps, "solana", ["tslax"]).map((r) => r.symbol)).toEqual(["TSLAon"]);
  expect(fallbackOptions(reps, "solana", []).map((r) => r.symbol)).toEqual(["TSLAon", "TSLAx"]);
  expect(fallbackOptions([rep("DKNG", "backpack", 9_000_000)], "solana", [])).toEqual([]);
});
