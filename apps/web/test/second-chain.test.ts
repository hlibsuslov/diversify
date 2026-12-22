/** When a save gives a one-chain strategy a second chain, the owner is asked; a strategy already on two is left alone. */
import { describe, expect, it } from "vitest";
import type { Basket, Strategy } from "@diversify/shared";
import { gainsChain } from "../src/features/strategies/lane-model.ts";

const basket = (id: string, chains: ("ethereum" | "bsc" | "solana")[]) =>
  ({
    id,
    chain: "ethereum",
    items: chains.map((chain) => ({ token: `t-${chain}`, weightBps: 10_000 / chains.length, ...(chain !== "ethereum" && { chain }) })),
  }) as Basket;
const strategy = (over: Partial<Strategy> = {}) =>
  ({ chain: "ethereum", lanes: [], lifecycle: "active", allocation: { mode: "basket", basketId: "a" }, ...over }) as Strategy;

const one = [basket("a", ["ethereum"]), basket("b", ["ethereum", "solana"])];

describe("gainsChain", () => {
  it("a basket that grows a second chain", () => {
    expect(gainsChain(strategy(), one, { strategy: strategy(), baskets: [basket("a", ["ethereum", "bsc"])] })).toBe("bsc");
  });

  it("a strategy pointed at a basket on two chains, also inside a rotation", () => {
    const rotation = strategy({ allocation: { mode: "rotation", basketIds: ["a", "b"], period: "week", anchor: "2026-01-01T00:00:00Z" } });
    expect(gainsChain(strategy(), one, { strategy: rotation, baskets: one })).toBe("solana");
  });

  it("not asked: already two chains, nothing new, or closed", () => {
    const two = strategy({ lanes: [{ chain: "ethereum" }, { chain: "solana" }] as Strategy["lanes"] });
    expect(gainsChain(two, one, { strategy: two, baskets: [basket("a", ["ethereum", "bsc"])] })).toBeNull();
    expect(gainsChain(strategy(), one, { strategy: strategy(), baskets: one })).toBeNull();
    const closed = strategy({ lifecycle: "archived" });
    expect(gainsChain(closed, one, { strategy: closed, baskets: [basket("a", ["ethereum", "bsc"])] })).toBeNull();
  });
});
