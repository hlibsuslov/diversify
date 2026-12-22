/** What a row of the baskets table says about a basket: its assets, what is wrong with one, and when a typical buy is known. */
import { describe, expect, it } from "vitest";
import type { Basket, Strategy, Token } from "@diversify/shared";
import { basketFacts, buyColumnShown, type ProfileView } from "../src/features/baskets/basket-facts.ts";

const basket: Basket = {
  id: "b",
  name: "Pair",
  chain: "solana",
  description: "",
  sector: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  items: [
    { token: "big", weightBps: 6000 },
    { token: "costly", weightBps: 1000 },
    { token: "dead", weightBps: 1000, chain: "bsc" },
    { token: "cash", weightBps: 2000 },
  ],
};
const token = (address: string, chain: "solana" | "bsc", halted = false) =>
  ({ chain, address, symbol: address.toUpperCase(), stock: halted ? { halted } : null, tags: [] }) as unknown as Token;
const tokens = [token("big", "solana"), token("costly", "solana"), token("dead", "bsc")];
const profile = (chain: "solana" | "bsc", address: string, grade: ProfileView["grade"], buyCostPct: number | null) => ({
  chain,
  token: address,
  grade,
  buyCostPct,
  stale: false,
});
const profiles = [profile("solana", "costly", "thin", 1.2), profile("bsc", "dead", "none", null)];
const user = (id: string) =>
  ({ id, name: id, allocation: { mode: "basket", basketId: "b" }, minBatchUsd: null, schedule: { mode: "per_deposit" } }) as unknown as Strategy;

describe("basketFacts", () => {
  const f = basketFacts(basket, tokens, profiles, [], 100);

  it("puts what can't be bought first, then what is costly, then by share", () => {
    expect(f.assets.map((a) => [a.symbol, a.issue])).toEqual([
      ["DEAD", "no_market"],
      ["COSTLY", "costly"],
      ["BIG", null],
      ["", null],
    ]);
  });

  it("works out one buy of each asset from the batch, and says nothing of a cost it did not measure", () => {
    expect(f.assets.map((a) => a.buyUsd)).toEqual([10, 10, 60, 20]);
    expect(f.assets.map((a) => a.costPct)).toEqual([null, 1.2, null, null]);
  });

  it("calls a halted token unbuyable whatever its market says", () => {
    expect(basketFacts(basket, [token("big", "solana", true)], [], [], 100).assets[0]).toMatchObject({ symbol: "BIG", issue: "halted" });
  });

  it("marks a token gone from its issuer's list, which is still bought, and a cost of an earlier day", () => {
    const gone = { ...token("big", "solana"), stock: { halted: false, unlistedSince: "2026-12-22T00:00:00.000Z" } } as unknown as Token;
    const old = { ...profile("solana", "big", "ok", 0.4), stale: true };
    const [first] = basketFacts(basket, [gone], [old], [], 100).assets;
    expect(first).toMatchObject({ symbol: "BIG", issue: "unlisted", costPct: 0.4, stale: true });
  });

  it("knows the chains of the assets", () => {
    expect(f.shares.map((s) => s.chain)).toEqual(["solana", "bsc"]);
  });
});

describe("the typical buy column", () => {
  const other = { ...basket, id: "c" };
  const third = { ...basket, id: "d" };
  it("is there when more than half of the baskets have a strategy to take the figure from", () => {
    expect(buyColumnShown([basket, other, third], [user("s")])).toBe(false);
    expect(buyColumnShown([basket], [user("s")])).toBe(true);
    expect(buyColumnShown([], [])).toBe(false);
  });
});
