import { normalizeAsset, type BatchPreview, type ChainKey, type Strategy, type StrategyPlanState } from "@diversify/shared";
import type { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOK_KEY } from "../../src/engine/address-book.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import {
  bootLanes,
  deriveWallet,
  depositOf,
  makeBasket,
  makeStrategy,
  seedToken,
  stable,
  stubLaneChains,
  stubLaneQuotes,
  withSeed,
  type LaneRig,
} from "./rig.ts";

type Preview = z.infer<typeof BatchPreview>;

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const SOL_TOKEN = "So11111111111111111111111111111111111111112";
const EVM_TO = `0x${"9".repeat(40)}`;
const SOL_TO = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let rig: LaneRig;
let strategy: Strategy;
let ethWalletId: string;
let bscWalletId: string;

/** Home chain Ethereum (60%), BNB Smart Chain (40%). */
async function setup(over: Record<string, unknown> = {}) {
  await withSeed(rig);
  const eth = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
  ]);
  strategy = await makeStrategy(rig, eth.id, basket.id, over);
  ethWalletId = eth.id;
  bscWalletId = strategy.lanes[1]?.walletId ?? "";
  stubLaneChains(rig.app);
  stubLaneQuotes(rig.app);
}
const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
const deposit = (walletId: string, chain: ChainKey, coin: "USDC" | "USDT", amount: number) =>
  planDeposit(rig.app.store, wallet(walletId), depositOf(rig.app, wallet(walletId), stable(chain, coin), usd(amount)));
const preview = async (id = strategy.id) => {
  const res = await rig.call<Preview>("POST", `/api/strategies/${id}/preview`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  seedToken(rig.app, "solana", SOL_TOKEN, "SOLT", 9);
  for (const chain of ["ethereum", "bsc", "solana"] as const)
    for (const coin of ["USDT", "USDC"] as const) seedToken(rig.app, chain, stable(chain, coin), coin, 6);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

describe("the preview of a strategy with lanes", () => {
  it("shows the other lane's buys on its own chain and wallet, and keeps the top level for the strategy's own chain", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const p = await preview();
    // Ethereum's lane: 6 of its own deposit, only its own token.
    expect(p.totalUsd).toBeCloseTo(6);
    expect(p.legs.map((l) => [l.assetIn, l.assetOut, l.symbolOut])).toEqual([[stable("ethereum", "USDC"), ETH_TOKEN, "ETHT"]]);
    expect(p.delivery).toMatchObject({ chain: "ethereum", source: wallet(ethWalletId).address });
    // BNB Smart Chain's lane: 4 of its own deposit, quoted and checked there, paid for in that chain's coin.
    expect(p.lanes).toHaveLength(1);
    const [bsc] = p.lanes ?? [];
    expect(bsc).toMatchObject({ chain: "bsc", walletId: bscWalletId, status: "ready", waitingReason: null, blockingReasons: [] });
    expect(bsc?.totalUsd).toBeCloseTo(4);
    expect(bsc?.legs.map((l) => [l.assetIn, l.assetOut, l.symbolOut])).toEqual([[stable("bsc", "USDT"), BSC_TOKEN, "BSCT"]]);
    expect(bsc?.legs[0]?.quote?.dex).toBe("pancake-v3");
    expect(bsc?.legs[0]?.check).toMatchObject({ ok: true });
    expect(bsc?.feeEstimateUsd).not.toBeNull();
    expect(bsc?.costs).toMatchObject({ swaps: 1 });
    expect(bsc?.delivery).toMatchObject({ chain: "bsc", source: wallet(bscWalletId).address, recipient: null, plan: "none" });
    // The Ethereum buy is not in the other lane's legs, and the other way round.
    expect(p.legs.some((l) => l.assetOut === BSC_TOKEN)).toBe(false);
  });

  it("does not show money owed to a lane as spendable where it landed, and says what the lane waits for", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const p = await preview();
    // 6 buy on Ethereum; the 4 that landed there for BNB Smart Chain are in neither lane's pot.
    expect(p.totalUsd).toBeCloseTo(6);
    const [bsc] = p.lanes ?? [];
    expect(bsc).toMatchObject({ chain: "bsc", status: "empty", legs: [], totalUsd: 0 });
    expect(bsc?.owed).toHaveLength(1);
    expect(bsc?.owed[0]).toMatchObject({ from: { chain: "ethereum", coin: "USDC" }, toChain: "bsc", usd: 4 });
    expect(bsc?.owed[0]?.reason.length).toBeGreaterThan(0);
    expect(bsc?.waitingReason).toMatch(/pot is empty/i);
  });

  it("says why a lane waits, in its own words and with its own pot", async () => {
    await setup({ schedule: { mode: "threshold", minBatchUsd: 20 } });
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const p = await preview();
    expect(p.status).toBe("waiting");
    expect(p.waitingReason).toMatch(/Accumulating: \$6\.00 of \$20\.00/);
    const [bsc] = p.lanes ?? [];
    expect(bsc?.status).toBe("waiting");
    expect(bsc?.waitingReason).toMatch(/Accumulating: \$4\.00 of \$20\.00/);
    expect(bsc?.blockingReasons).toContain("BELOW_MINIMUM");
    // The legs are still shown for information, as on the strategy's own chain.
    expect(bsc?.legs).toHaveLength(1);
  });

  it("is the same as before for a strategy on one chain: no lanes in the answer", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const single = await makeStrategy(rig, eth.id, basket.id);
    stubLaneChains(rig.app);
    stubLaneQuotes(rig.app);
    deposit(eth.id, "ethereum", "USDC", 10);
    const p = await preview(single.id);
    expect(Object.keys(p)).not.toContain("lanes");
    expect(p.legs).toHaveLength(1);
    expect(p.totalUsd).toBeCloseTo(10);
  });

  it("delivers each lane to the address of its chain family, and the home chain to its own", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 4_000 },
      { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      { token: SOL_TOKEN, weightBps: 3_000, chain: "solana" },
    ]);
    rig.app.store.setKv(
      BOOK_KEY,
      (
        [
          ["ethereum", EVM_TO],
          ["bsc", EVM_TO],
          ["solana", SOL_TO],
        ] as [ChainKey, string][]
      ).map(([chain, address], i) => ({
        id: `b${i}`,
        chain,
        address: normalizeAsset(chain, address),
        label: `Cold ${chain}`,
        createdAt: new Date().toISOString(),
      })),
    );
    strategy = await makeStrategy(rig, eth.id, basket.id, {
      destination: { mode: "forward", address: EVM_TO, delivery: "forward", family: { solana: SOL_TO } },
    });
    stubLaneChains(rig.app);
    stubLaneQuotes(rig.app, { solana: true });
    for (const lane of strategy.lanes) {
      const chain = lane.chain;
      deposit(lane.walletId, chain, chain === "solana" ? "USDC" : "USDT", 10);
    }
    const p = await preview();
    expect(p.delivery).toMatchObject({ chain: "ethereum", recipient: EVM_TO, recipientLabel: "Cold ethereum", plan: "forward" });
    const byChain = Object.fromEntries((p.lanes ?? []).map((l) => [l.chain, l]));
    expect(Object.keys(byChain).sort()).toEqual(["bsc", "solana"]);
    expect(byChain.bsc?.delivery).toMatchObject({ chain: "bsc", recipient: EVM_TO, recipientLabel: "Cold bsc", plan: "forward" });
    expect(byChain.solana?.delivery).toMatchObject({ chain: "solana", recipient: SOL_TO, recipientLabel: "Cold solana", plan: "forward" });
    expect(byChain.solana?.legs.map((l) => l.assetOut)).toEqual([SOL_TOKEN]);
    expect(byChain.solana?.legs[0]?.assetIn).toBe(stable("solana", "USDC"));
    // Each lane's own wallet signs: the source is that lane's address.
    const walletOf = (chain: string) => strategy.lanes.find((l) => l.chain === chain)?.address;
    expect(byChain.solana?.delivery?.source).toBe(walletOf("solana"));
    expect(byChain.bsc?.delivery?.source).toBe(walletOf("bsc"));
  });

  it("holds a lane whose family has no address: its tokens stay on its wallet", async () => {
    await setup();
    deposit(bscWalletId, "bsc", "USDT", 10);
    const p = await preview();
    expect(p.lanes?.[0]?.delivery).toMatchObject({ plan: "none", recipient: null });
  });
});

describe("the plan state of a strategy with lanes", () => {
  it("reads each other lane on its own wallet: its pot, its asset, its own reasons", async () => {
    await setup({ schedule: { mode: "threshold", minBatchUsd: 20 } });
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const state = (await rig.call<StrategyPlanState>("GET", `/api/strategies/${strategy.id}/plan-state`)).body;
    // Everything at the top is the strategy's own chain's lane, as before.
    expect(state.funds.map((f) => f.asset)).toEqual([stable("ethereum", "USDC")]);
    expect(state.totalUsd).toBe(6);
    expect(state.lanes).toHaveLength(1);
    const [bsc] = state.lanes ?? [];
    expect(bsc).toMatchObject({ chain: "bsc", walletId: bscWalletId, totalUsd: 4, canExecuteNow: false });
    expect(bsc?.funds.map((f) => [f.asset, f.symbol, f.total])).toEqual([[stable("bsc", "USDT"), "USDT", usd(4).toString()]]);
    expect(state.funds.map((f) => f.symbol)).toEqual(["USDC"]);
    expect(bsc?.blockingReasons).toContain("BELOW_MINIMUM");
  });

  it("has no lanes on a strategy on one chain", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const single = await makeStrategy(rig, eth.id, basket.id);
    const state = (await rig.call<StrategyPlanState>("GET", `/api/strategies/${single.id}/plan-state`)).body;
    expect(Object.keys(state)).not.toContain("lanes");
  });
});
