/**
 * What a strategy with lanes says about moves between its chains: which switch holds owed money (the server's order), and what each
 * lane is made of (its share of the basket, its tokens, its wallet). Read-only: nothing here turns a switch on.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_CROSS_CHAIN, type Basket, type Settings, type StrategyLane } from "@diversify/shared";
import { laneMoveGate, laneRows } from "../src/features/strategies/lane-gate.ts";

type GateSettings = Pick<Settings, "crossChain" | "killSwitch" | "tradingMode" | "liveAllowedByEnv">;
const on: GateSettings = {
  crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: true, autoLanes: true },
  killSwitch: false,
  tradingMode: "live",
  liveAllowedByEnv: true,
};

describe("laneMoveGate", () => {
  it("names the first switch that holds a move, in the server's order", () => {
    expect(laneMoveGate({ ...on, crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false } }, true)).toBe("off");
    // Bridging off wins even when the lane switch was left on.
    expect(laneMoveGate({ ...on, crossChain: { ...on.crossChain, enabled: false } }, true)).toBe("off");
    expect(laneMoveGate({ ...on, crossChain: { ...on.crossChain, autoLanes: false } }, true)).toBe("lanesOff");
    expect(laneMoveGate({ ...on, killSwitch: true }, true)).toBe("stopped");
    expect(laneMoveGate({ ...on, crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false }, killSwitch: true }, true)).toBe("off");
  });

  it("moves on paper unless live trading is on and allowed", () => {
    expect(laneMoveGate(on, true)).toBe("live");
    expect(laneMoveGate({ ...on, tradingMode: "paper" }, true)).toBe("paper");
    expect(laneMoveGate({ ...on, liveAllowedByEnv: false }, true)).toBe("paper");
  });

  it("the strategy's own switch is read first: off, nothing is owed, whatever else holds moves (ADR 0011)", () => {
    expect(laneMoveGate(on, true, false)).toBe("strategyOff");
    expect(laneMoveGate({ ...on, killSwitch: true }, true, false)).toBe("strategyOff");
    expect(laneMoveGate({ ...on, crossChain: { ...on.crossChain, enabled: false } }, true, false)).toBe("strategyOff");
    expect(laneMoveGate(on, false, false)).toBe("strategyOff");
  });

  it("a paused or closed strategy is never funded, after the switches are read", () => {
    expect(laneMoveGate(on, false)).toBe("inactive");
    expect(laneMoveGate({ ...on, tradingMode: "paper" }, false)).toBe("inactive");
    expect(laneMoveGate({ ...on, killSwitch: true }, false)).toBe("stopped");
    expect(laneMoveGate({ ...on, crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false } }, false)).toBe("off");
  });
});

const EVM = "0x6F2c8A41d09B7e35C1a8E4b7D3f9026A5c1B8e47";
const SOL = "Hq3Tn7WvXk2RbYd9LpFz5sMcAe8UjGo4NiVt6KxBrZwD";
const T = (n: number) => `0x${String(n).repeat(40).slice(0, 40)}`;
const basket = {
  chain: "ethereum",
  items: [
    { token: T(1), weightBps: 4000 },
    { token: T(2), weightBps: 2000 },
    { token: "So11111111111111111111111111111111111111112", weightBps: 2500, chain: "solana" },
    { token: T(3), weightBps: 1000, chain: "bsc" },
    { token: "cash", weightBps: 500 },
  ],
} as unknown as Basket;
const lanes: StrategyLane[] = [
  { chain: "ethereum", walletId: "w_eth", address: EVM },
  { chain: "solana", walletId: "w_sol", address: SOL },
  { chain: "bsc", walletId: "w_bsc", address: EVM },
];

describe("laneRows", () => {
  it("one row per lane in the strategy's order: share, tokens on that chain, wallet; cash is no lane's", () => {
    const rows = laneRows(lanes, basket);
    expect(rows.map((r) => r.chain)).toEqual(["ethereum", "solana", "bsc"]);
    expect(rows.map((r) => r.bps)).toEqual([6000, 2500, 1000]);
    expect(rows[0]!.tokens).toEqual([T(1), T(2)]);
    expect(rows[1]!.tokens).toEqual(["So11111111111111111111111111111111111111112"]);
    expect(rows[2]!.address).toBe(EVM);
  });

  it("a lane whose chain left the basket keeps its row (its wallet still holds money) at 0%", () => {
    const rows = laneRows(lanes, { ...basket, items: basket.items.filter((i) => i.chain !== "bsc") });
    expect(rows.find((r) => r.chain === "bsc")).toMatchObject({ bps: 0, tokens: [] });
  });

  it("nothing for a strategy on one chain or without its basket", () => {
    expect(laneRows([], basket)).toEqual([]);
    expect(laneRows(lanes, undefined)).toEqual([]);
  });
});
