import { CHAIN_STABLES, type DepositSplit } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { loadMock, unloadMock } from "./mock-api.ts";

// The dev mock splits a test deposit the way the server books it (issue #60), so the panel shows on the mock what it shows live.

const usdtBsc = CHAIN_STABLES.bsc.find((s) => s.symbol === "USDT")?.address ?? "";
const usdcSol = CHAIN_STABLES.solana.find((s) => s.symbol === "USDC")?.address ?? "";

afterEach(unloadMock);

async function simulate(walletId: string, asset: string, amount: string): Promise<DepositSplit> {
  const call = await loadMock();
  const dep = await call("POST", "/deposits/simulate", { walletId, asset, amount });
  expect(dep.status).toBe(200);
  const split = await call("GET", `/deposits/${(dep.body as { id: string }).id}/split`);
  return split.body as DepositSplit;
}

describe("a test deposit on a lane's wallet", () => {
  it("is split over the lanes: the landing lane's share and the cash stay there, the others are held for theirs", async () => {
    const split = await simulate("w_lane_sol", usdcSol, "50000000"); // $50, the strategy takes 10%
    const [lanes] = split.strategies;
    expect(lanes?.usd).toBe(5);
    expect(lanes?.parts.map((p) => [p.chain, p.status, p.usd])).toEqual([
      ["solana", "scheduled", 1.5],
      ["solana", "cash", 0.25],
      ["ethereum", "held", 2.75],
      ["bsc", "held", 0.5],
    ]);
  });

  it("under the strategy's minimum is set aside per chain, as the server books it, the cash with the landing lane", async () => {
    const split = await simulate("w_lane_bsc", usdtBsc, "3000000000000000000"); // $3 under the $5 minimum
    const [lanes] = split.strategies;
    expect(lanes?.parts.every((p) => p.status === "ignored")).toBe(true);
    expect(lanes?.parts.map((p) => p.chain).sort()).toEqual(["bsc", "ethereum", "solana"]);
    expect(lanes?.parts.reduce((n, p) => n + BigInt(p.amount), 0n)).toBe(300000000000000000n);
  });
});
