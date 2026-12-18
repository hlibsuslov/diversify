/**
 * The basket editor's "By chain" view (docs/design/cross-chain-ux.md, #63): the rows grouped by the engine's chain, each chain's share
 * of a typical deposit priced by the lane preview. Read-only: nothing here changes a weight.
 */
import { describe, expect, it } from "vitest";
import { CASH, laneRoutes, previewLanes } from "@diversify/shared";
import { depositSplit, groupByChain, laneCost, lanePreviewRequest } from "../src/features/baskets/by-chain.ts";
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

  it("asks nothing for one chain or shares that don't add up", () => {
    const one = groupByChain([row("0xa", 10_000)], "ethereum");
    expect(lanePreviewRequest(one.groups, one.cashBps, "ethereum", 100)).toBeNull();
    const short = groupByChain([row("0xa", 5000), row("sol", 3000, "solana")], "ethereum");
    expect(lanePreviewRequest(short.groups, short.cashBps, "ethereum", 100)).toBeNull();
  });
});

describe("what moving each chain's share costs", () => {
  const { groups, cashBps } = groupByChain(ROWS, "ethereum");
  const routes = laneRoutes(() => true);

  it("names the home chain, prices a share that moves now, and one that waits at its minimum", () => {
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 10_000)!;
    const preview = previewLanes(req, routes, 0.5);
    expect(laneCost(preview, "ethereum", 10_000)).toEqual({ kind: "home" });
    const sol = laneCost(preview, "solana", 10_000);
    expect(sol?.kind).toBe("moves");
    // A transfer made now: its own cost over the whole deposit.
    const move = preview.plan.transfers.find((x) => x.to.chain === "solana")!;
    expect(sol).toEqual({ kind: "moves", pct: (100 * move.costUsd) / 10_000 });
  });

  it("a small deposit's shares wait, and the split says what stays, moves and waits", () => {
    const req = lanePreviewRequest(groups, cashBps, "ethereum", 10)!;
    const preview = previewLanes(req, routes, 0.5);
    const split = depositSplit(preview, 10);
    expect(split.moves).toBe(0);
    expect(split.waits).toBeGreaterThan(0);
    expect(split.stays + split.waits).toBeCloseTo(10, 6);
    expect(split.minUsd).not.toBeNull();
    const sol = laneCost(preview, "solana", 10);
    expect(sol?.kind === "moves" && sol.pct > 0 && sol.pct <= 0.5).toBe(true);
  });
});
