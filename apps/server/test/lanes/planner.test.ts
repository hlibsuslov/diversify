import { minTransferUsd, planLanes, previewLanes, routeCostUsd, type LaneAsset, type LanePlanInput, type LaneRoute } from "@diversify/shared";
import { describe, expect, it } from "vitest";

const A = (chain: LaneAsset["chain"], coin: LaneAsset["coin"]): LaneAsset => ({ chain, coin });
const route = (from: LaneAsset, to: LaneAsset, over: Partial<LaneRoute> = {}): LaneRoute => ({
  from,
  to,
  provider: from.chain === to.chain ? "local_swap" : "relay",
  fixedUsd: 0.05,
  bps: 0,
  timeSec: 5,
  executable: true,
  reason: null,
  basis: "measured",
  asOf: "2026-12-17",
  ...over,
});

function input(over: Partial<LanePlanInput> = {}): LanePlanInput {
  return {
    shares: [
      { chain: "solana", bps: 5_000 },
      { chain: "ethereum", bps: 5_000 },
    ],
    deposit: { chain: "solana", coin: "USDT", usd: 100 },
    routes: [route(A("solana", "USDT"), A("ethereum", "USDT")), route(A("solana", "USDT"), A("ethereum", "USDC"), { bps: 1 })],
    maxFeePct: 0.5,
    executableOnly: true,
    ...over,
  };
}

describe("lane cost model", () => {
  it("prices a fixed part and a share, and finds the smallest amount within a limit", () => {
    expect(routeCostUsd({ fixedUsd: 0.05, bps: 10 }, 100)).toBeCloseTo(0.15);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 0 }, 0.5)).toBeCloseTo(10);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 25 }, 0.5)).toBeCloseTo(20);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 50 }, 0.5)).toBeNull();
  });
});

describe("planLanes", () => {
  it("moves nothing when every lane is on the chain the money landed on", () => {
    const p = planLanes(input({ shares: [{ chain: "solana", bps: 10_000 }] }));
    expect(p.transfers).toEqual([]);
    expect(p.waits).toEqual([]);
    expect(p.lanes).toEqual([{ chain: "solana", bps: 10_000, usd: 100, local: true }]);
  });

  it("moves another lane's share on the cheapest route within the limit", () => {
    const p = planLanes(input());
    expect(p.transfers).toHaveLength(1);
    expect(p.transfers[0]).toMatchObject({ from: A("solana", "USDT"), to: A("ethereum", "USDT"), usd: 50, costUsd: 0.05, providers: ["relay"] });
    expect(p.costPct).toBeCloseTo(0.05);
  });

  it("lets a small share wait and says the amount it waits for", () => {
    const p = planLanes(input({ deposit: { chain: "solana", coin: "USDT", usd: 2 } }));
    expect(p.transfers).toEqual([]);
    expect(p.waits).toEqual([
      expect.objectContaining({ toChain: "ethereum", usd: 1, minTransferUsd: 10, reason: expect.stringContaining("Waits until $10.00") }),
    ]);
    expect(p.costUsd).toBe(0);
  });

  it("moves what waited together with the new share: one fixed fee", () => {
    const p = planLanes(input({ deposit: { chain: "solana", coin: "USDT", usd: 2 }, owed: [{ from: A("solana", "USDT"), toChain: "ethereum", usd: 9 }] }));
    expect(p.waits).toEqual([]);
    expect(p.transfers).toEqual([expect.objectContaining({ usd: 10, costUsd: 0.05 })]);
  });

  it("keeps owed money from another chain apart from this deposit", () => {
    const routes = [...input().routes, route(A("bsc", "USDT"), A("ethereum", "USDT"))];
    const p = planLanes(input({ routes, owed: [{ from: A("bsc", "USDT"), toChain: "ethereum", usd: 30 }] }));
    expect(p.transfers.map((t) => [t.from.chain, t.usd])).toEqual([
      ["bsc", 30],
      ["solana", 50],
    ]);
  });

  it("adds the swap on arrival when a route delivers a coin the lane doesn't buy with", () => {
    const routes = [
      route(A("solana", "USDT"), A("ethereum", "USDT"), { fixedUsd: 0.02 }),
      route(A("ethereum", "USDT"), A("ethereum", "USDC"), { fixedUsd: 0.3, bps: 1 }),
      route(A("solana", "USDT"), A("ethereum", "USDC"), { fixedUsd: 0.03, bps: 1 }),
    ];
    const p = planLanes(input({ routes, preferredCoin: { ethereum: "USDC" } }));
    // Straight to USDC ($0.035) beats USDT then a swap on Ethereum ($0.325).
    expect(p.transfers[0]).toMatchObject({ to: A("ethereum", "USDC"), providers: ["relay"], costUsd: 0.035 });

    const onlyVia = planLanes(input({ routes: routes.slice(0, 2), preferredCoin: { ethereum: "USDC" }, maxFeePct: 1 }));
    expect(onlyVia.transfers[0]).toMatchObject({ to: A("ethereum", "USDC"), providers: ["relay", "local_swap"], costUsd: 0.325 });
  });

  it("plans only routes the engine can run, and prices the others in a preview", () => {
    const routes = [route(A("solana", "USDT"), A("ethereum", "USDT"), { executable: false, reason: "plan-only" })];
    const run = planLanes(input({ routes }));
    expect(run.transfers).toEqual([]);
    expect(run.waits[0]?.reason).toBe("No route this engine can run yet");

    const preview = planLanes(input({ routes, executableOnly: false }));
    expect(preview.transfers[0]).toMatchObject({ executable: false, usd: 50 });
  });

  it("says when no size ever moves within the limit", () => {
    const routes = [route(A("solana", "USDT"), A("ethereum", "USDT"), { bps: 80 })];
    const p = planLanes(input({ routes }));
    expect(p.waits[0]).toMatchObject({ minTransferUsd: null, reason: "Moving it costs more than 0.5% at any size" });
  });

  it("refuses shares that are not a whole basket", () => {
    expect(() => planLanes(input({ shares: [{ chain: "solana", bps: 4_000 }] }))).toThrow(/100%/);
    expect(() =>
      planLanes(
        input({
          shares: [
            { chain: "solana", bps: 5_000 },
            { chain: "solana", bps: 5_000 },
          ],
        }),
      ),
    ).toThrow(/once/);
  });
});

describe("previewLanes", () => {
  it("prices the basket fed from every stablecoin of its chains, and the split deposit", () => {
    const routes = [
      route(A("solana", "USDT"), A("ethereum", "USDT")),
      route(A("solana", "USDC"), A("ethereum", "USDT")),
      route(A("ethereum", "USDT"), A("solana", "USDT"), { fixedUsd: 0.1 }),
      route(A("ethereum", "USDC"), A("solana", "USDT"), { fixedUsd: 0.1, executable: false, reason: "plan-only" }),
    ];
    const p = previewLanes({ shares: input().shares, deposit: { chain: "solana", coin: "USDT", usd: 100 }, sizesUsd: [2, 100] }, routes, 0.5);
    expect(p.maxFeePct).toBe(0.5);
    expect(p.splitDeposit).toEqual([
      { chain: "solana", usd: 50 },
      { chain: "ethereum", usd: 50 },
    ]);
    // 2 chains x 2 coins x 2 sizes.
    expect(p.scenarios).toHaveLength(8);
    const small = p.scenarios.find((s) => s.deposit.chain === "solana" && s.deposit.coin === "USDT" && s.usd === 2);
    // $1 waits for $10; once it moves it pays $0.05 per $10: $0.005 of a $2 deposit. It moves later on a route that runs here.
    expect(small).toMatchObject({ costUsd: 0, movedUsd: 0, waitingUsd: 1, steadyCostPct: 0.25, executable: true });
    const big = p.scenarios.find((s) => s.deposit.chain === "ethereum" && s.deposit.coin === "USDC" && s.usd === 100);
    expect(big).toMatchObject({ costUsd: 0.1, movedUsd: 50, executable: false });
    expect(p.notes[0]).toMatch(/can't run/);
  });
});
