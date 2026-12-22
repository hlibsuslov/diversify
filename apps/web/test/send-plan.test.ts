/** How much to send to each chain when the strategy doesn't move money: the basket's token weights over the amount. */
import { describe, expect, it } from "vitest";
import { sendPlan } from "../src/features/strategies/lane-model.ts";

const shares = [
  { chain: "solana" as const, bps: 7000 },
  { chain: "bsc" as const, bps: 3000 },
];
const amounts = (usd: number, list: { chain: "solana" | "bsc"; bps: number }[] = shares) => sendPlan(list, usd, null).map((x) => x.usd);

describe("sendPlan", () => {
  it("$3, $5 and $10 at 70/30", () => {
    expect(amounts(3)).toEqual([2.1, 0.9]);
    expect(amounts(5)).toEqual([3.5, 1.5]);
    expect(amounts(10)).toEqual([7, 3]);
  });

  it("the stablecoin share is left out: weights scale to the whole send", () => {
    expect(
      amounts(10, [
        { chain: "solana", bps: 6300 },
        { chain: "bsc", bps: 2700 },
      ]),
    ).toEqual([7, 3]);
  });

  it("parts add up to the amount to the cent; the largest takes what rounding leaves", () => {
    const thirds = [
      { chain: "solana" as const, bps: 3334 },
      { chain: "bsc" as const, bps: 3333 },
      { chain: "bsc" as const, bps: 3333 },
    ];
    const got = amounts(10, thirds);
    expect(got).toEqual([3.34, 3.33, 3.33]);
  });

  // The engine values each send on its own and sets one under the minimum deposit aside for good (engine/dust.ts).
  it("a part under the minimum is never proposed: it is saved up and sent once in N deposits", () => {
    expect(sendPlan(shares, 5, 2).map((x) => [x.usd, x.every])).toEqual([
      [3.5, 1],
      [3, 2],
    ]);
    expect(sendPlan(shares, 3, 2).map((x) => [x.usd, x.every])).toEqual([
      [2.1, 1],
      [2.7, 3],
    ]);
    expect(sendPlan(shares, 3, null).map((x) => x.every)).toEqual([1, 1]);
  });

  it("a part equal to the minimum is saved up too: a stablecoin a little under $1 would leave it short", () => {
    expect(sendPlan(shares, 10, 3).map((x) => x.every)).toEqual([1, 2]);
  });

  it("no amount or no weights: nothing", () => {
    expect(sendPlan(shares, 0, null)).toEqual([]);
    expect(sendPlan([], 5, null)).toEqual([]);
  });
});
