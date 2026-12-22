/**
 * The basket editor's "By chain" view (docs/design/cross-chain-ux.md, #63): the rows grouped by the engine's chain, each chain's share
 * of a typical deposit priced by the lane preview. Read-only: nothing here changes a weight.
 */
import { describe, expect, it } from "vitest";
import { CASH, LANE_RUNNABLE, laneRoutes, previewLanes } from "@diversify/shared";
import { depositCoin, depositSplit, groupByChain, laneCost, lanePreviewRequest, moveEstimate } from "../src/features/baskets/by-chain.ts";
import type { WeightRow } from "../src/features/baskets/weight-math.ts";

const row = (token: string, bps: number, chain?: WeightRow["chain"]): WeightRow => ({ token, bps, pinned: 0, ...(chain && { chain }) });
const ROWS = [row("0xgold", 4000), row("sol-visa", 3000, "solana"), row("0xlink", 1500), row("0xcake", 1000, "bsc"), row(CASH, 500)];

describe("grouping a basket by chain", () => {
  it("puts the basket's chain first, sums each chain's share and keeps the stablecoins apart", () => {
    const { groups, cashBps } = groupByChain(ROWS, "ethereum");
    expect(groups.map((g) => [g.chain, g.bps, g.rows.map((r) => r.i)])).toEqual([
      ["ethereum", 5500, [0, 2]],
      ["solana", 3000, [1]],
      ["bsc", 1000, [3]],
    ]);
    expect(cashBps).toBe(500);
  });

  it("leaves the home chain out when no token is on it", () => {
    expect(groupByChain([row("sol", 10_000, "solana")], "ethereum").groups.map((g) => g.chain)).toEqual(["solana"]);
  });
});

describe("the lane preview request", () => {
  it("scales the chains' shares of the invested part to 100% and deposits on the home chain without the cash share", () => {
    const { groups, cashBps } = groupByChain(ROWS, "ethereum");
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 100);
    expect(req?.deposit).toEqual({ chain: "ethereum", coin: "USDT", usd: 95 });
    expect(req?.shares).toEqual([
      { chain: "ethereum", bps: 5791 },
      { chain: "solana", bps: 3157 },
      { chain: "bsc", bps: 1052 },
    ]);
    expect(req?.shares.reduce((s, x) => s + x.bps, 0)).toBe(10_000);
  });

  it("asks for a basket whose every token sits on one other chain: all of the invested part moves there", () => {
    const away = groupByChain([row("sol", 9000, "solana"), row(CASH, 1000)], "ethereum");
    expect(lanePreviewRequest(away.groups, away.cashBps, "ethereum", 100)).toEqual({
      shares: [{ chain: "solana", bps: 10_000 }],
      deposit: { chain: "ethereum", coin: "USDT", usd: 90 },
    });
  });

  it("deposits in the coin the strategies take, when they name one", () => {
    const { groups, cashBps } = groupByChain(ROWS, "ethereum");
    expect(lanePreviewRequest(groups, cashBps, "ethereum", 100, "USDC")?.deposit.coin).toBe("USDC");
  });

  it("asks nothing for one chain or shares that don't add up", () => {
    const one = groupByChain([row("0xa", 10_000)], "ethereum");
    expect(lanePreviewRequest(one.groups, one.cashBps, "ethereum", 100)).toBeNull();
    const short = groupByChain([row("0xa", 5000), row("sol", 3000, "solana")], "ethereum");
    expect(lanePreviewRequest(short.groups, short.cashBps, "ethereum", 100)).toBeNull();
  });
});

describe("the coin a deposit comes in", () => {
  const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
  it("is the one stablecoin every strategy on the basket names, else none", () => {
    expect(depositCoin("ethereum", [[USDC]])).toBe("USDC");
    expect(depositCoin("ethereum", [[USDC], [USDC.toUpperCase().replace("0X", "0x")]])).toBe("USDC");
    expect(depositCoin("ethereum", [[USDC], [USDT]])).toBeUndefined();
    expect(depositCoin("ethereum", [["*"]])).toBeUndefined();
    expect(depositCoin("ethereum", [])).toBeUndefined();
  });
});

describe("what moving each chain's share costs", () => {
  const { groups, cashBps } = groupByChain(ROWS, "ethereum");
  const routes = laneRoutes(() => true, LANE_RUNNABLE);

  it("names the home chain and prices each other share on the routes the lane funder runs", () => {
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 10_000)!;
    const preview = previewLanes(req, routes, 0.5);
    expect(laneCost(preview, "ethereum", 10_000)).toEqual({ kind: "home" });
    const sol = laneCost(preview, "solana", 10_000);
    expect(sol).toMatchObject({ kind: "moves", live: true });
    expect(sol?.kind === "moves" && sol.pct > 0 && sol.pct < 0.5).toBe(true);
  });

  it("says a share is priced only, when no route the funder runs reaches its chain", () => {
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 10_000)!;
    const preview = previewLanes(
      req,
      laneRoutes(() => true),
      0.5,
    );
    expect(laneCost(preview, "solana", 10_000)).toMatchObject({ kind: "moves", live: false });
  });

  it("a small deposit's shares are owed to the other chains, and the split says what stays and what is owed", () => {
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 10)!;
    const preview = previewLanes(req, routes, 0.5);
    const split = depositSplit(preview, 10);
    expect(split.owed).toBeGreaterThan(0);
    expect(split.stays + split.owed).toBeCloseTo(10, 6);
    const sol = laneCost(preview, "solana", 10);
    expect(sol?.kind === "moves" && sol.pct > 0 && sol.pct <= 0.5).toBe(true);
  });
});

describe("what moving a small share means: how many deposits and how much", () => {
  const two = groupByChain([row("sol", 7000, "solana"), row("0xcake", 3000, "bsc")], "solana");
  const preview = previewLanes(
    lanePreviewRequest(two.groups, two.cashBps, "solana", 5)!,
    laneRoutes(() => true, LANE_RUNNABLE),
    0.5,
  );

  it("counts the deposits that reach the smallest transfer, and prices that one transfer", () => {
    const move = moveEstimate(preview, "bsc");
    expect(move).toMatchObject({ kind: "moves", shareUsd: 1.5 });
    if (move?.kind !== "moves") return;
    expect(move.deposits).toBeGreaterThan(1);
    expect(move.feeUsd).toBeGreaterThan(0);
    // The fee of the transfer that happens stays within the owner's limit.
    expect(move.feeUsd).toBeLessThanOrEqual((move.deposits * 1.5 * 0.5) / 100);
  });

  it("says nothing about a chain nothing is owed to", () => {
    expect(moveEstimate(preview, "solana")).toBeNull();
  });
});
