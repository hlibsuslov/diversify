import { describe, expect, it } from "vitest";
import { planStateText } from "../src/replan-tools.ts";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, strategyFixture, textOf, tool } from "./helpers.ts";

/** A strategy with a basket on several chains: the preview, the plan state and the runs name each lane, its wallet and its chain. */

const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const costs = {
  swaps: 1,
  networkFeeNative: "1000",
  networkFeeUsd: 0.2,
  baseFeePerSwapNative: null,
  priorityFeePerSwapNative: null,
  feeEstimateStale: false,
  rentNative: "0",
  rentUsd: 0,
  newAccounts: 0,
  reserveNative: "1",
  nativeBalance: "100",
  nativeShortfall: "0",
};
const lane = {
  chain: "bsc",
  walletId: "w_bsc",
  totalUsd: 4,
  feeEstimateUsd: 0.2,
  legs: [
    {
      assetIn: BSC_USDT,
      assetOut: BSC_TOKEN,
      symbolOut: "BSCT",
      amountIn: "4000000",
      usdValue: 4,
      targetWeightBps: 10_000,
      currentWeightBps: null,
      quote: null,
      error: null,
      check: { ok: true, code: null, reason: null },
    },
  ],
  costs,
  delivery: {
    chain: "bsc",
    source: "0x1111111111111111111111111111111111111111",
    recipient: "0x9999999999999999999999999999999999999999",
    recipientLabel: "Cold",
    policy: "forward",
    plan: "forward",
    swapFeeUsd: 0.2,
    forwardFeeUsd: 0.1,
    transactions: 2,
  },
  status: "waiting",
  waitingReason: "Accumulating: $4.00 of $20.00",
  blockingReasons: ["BELOW_MINIMUM"],
  nextCheckAt: null,
  owed: [{ from: { chain: "ethereum", coin: "USDC" }, toChain: "bsc", usd: 4, minTransferUsd: 5.79, reason: "Waits until $5.79" }],
};
const preview = { basketId: "b1", totalUsd: 6, feeEstimateUsd: 0.3, legs: [], costs: null, status: "waiting", lanes: [lane] };

describe("a strategy across chains in MCP", () => {
  it("preview_batch gives every lane its own batch: its chain, wallet, wait, owed money and delivery", async () => {
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture({ chain: "ethereum" }) },
      "POST /api/strategies/s1/preview": { body: preview },
    });
    const result = await tool("preview_batch").call({ strategyId: "s1" }, createToolContext(api));
    const text = textOf(result);
    expect(text).toContain("Next batch on Ethereum (the strategy's own chain)");
    expect(text).toContain("Lane BNB Smart Chain (wallet w_bsc): WAITING");
    expect(text).toContain("Accumulating: $4.00 of $20.00");
    expect(text).toContain("Owed to this lane: $4.00 from USDC on Ethereum, moves from $5.79");
    expect(text).toContain("Next batch on BNB Smart Chain: total $4.00");
    expect(text).toContain("Delivery on BNB Smart Chain");
    expect(text).toContain("BSCT");
    expect((result.structuredContent as { preview: { lanes: unknown[] } }).preview.lanes).toHaveLength(1);
  });

  it("preview_batch reads as before without lanes", async () => {
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture({ chain: "ethereum" }) },
      "POST /api/strategies/s1/preview": { body: { ...preview, lanes: undefined } },
    });
    const text = textOf(await tool("preview_batch").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("Next batch: total $6.00");
    expect(text).not.toContain("Lane ");
  });

  it("the plan state names each other lane with its own funds and reasons", () => {
    const text = planStateText({
      strategyId: "s1",
      checkedAt: "2026-12-18T10:00:00.000Z",
      configurationVersion: 1,
      configFingerprint: "abc",
      lifecycle: "active",
      enabled: true,
      funds: [],
      totalUsd: 6,
      availableUsd: 6,
      reservedUsd: 0,
      pendingSettlementUsd: 0,
      stalePlans: 0,
      requiresReplanning: false,
      canExecuteNow: false,
      blockingReasons: ["BELOW_MINIMUM"],
      waitingReason: "Accumulating: $6.00 of $20.00",
      nextCheckAt: null,
      nextAction: "WAIT_FOR_DEPOSITS",
      lanes: [
        {
          chain: "bsc",
          walletId: "w_bsc",
          funds: [
            {
              asset: BSC_USDT,
              symbol: "USDT",
              decimals: 6,
              total: "4000000",
              available: "4000000",
              reserved: "0",
              staleReserved: "0",
              unsignedBuys: "0",
              pendingSettlement: "0",
            },
          ],
          totalUsd: 4,
          availableUsd: 4,
          reservedUsd: 0,
          pendingSettlementUsd: 0,
          stalePlans: 0,
          canExecuteNow: false,
          blockingReasons: ["BELOW_MINIMUM"],
          waitingReason: "Accumulating: $4.00 of $20.00",
          nextCheckAt: null,
          nextAction: "WAIT_FOR_DEPOSITS",
        },
      ],
    });
    expect(text).toContain("Lane BNB Smart Chain (wallet w_bsc): USD total $4.00");
    expect(text).toContain("«USDT» 4000000 available of 4000000");
    expect(text).toContain("Accumulating: $4.00 of $20.00");
  });

  it("preflight_strategy and prepare_run take the wallet of the lane to run", async () => {
    const preflight = {
      strategyId: "s1",
      chain: "bsc",
      wallet: { id: "w_bsc", address: "0x1" },
      lanes: [
        { chain: "ethereum", walletId: "w_eth", address: "0x2" },
        { chain: "bsc", walletId: "w_bsc", address: "0x1" },
      ],
    };
    const { api, calls } = fakeApi({
      "GET /api/strategies/s1/preflight": {
        body: {
          ...preflight,
          tradingMode: "paper",
          signs: false,
          killSwitch: false,
          vaultUnlocked: true,
          chainHealthy: true,
          chainError: null,
          funding: [],
          readiness: { strategyId: "s1", potReason: null, funds: [], assets: [], groups: [] },
          blockers: [],
        },
      },
    });
    const text = textOf(await tool("preflight_strategy").call({ strategyId: "s1", walletId: "w_bsc" }, createToolContext(api)));
    expect(calls[0]?.query).toEqual({ walletId: "w_bsc" });
    expect(text).toContain("this is the BNB Smart Chain lane, paying from wallet w_bsc");
    expect(text).toContain("Ethereum w_eth; BNB Smart Chain w_bsc");

    const { api: api2, calls: calls2 } = fakeApi({
      "POST /api/runs": { status: 400, body: { error: "not_a_lane_wallet", message: "no", nextAction: "Pick a lane wallet" } },
    });
    await tool("prepare_run").call({ strategyId: "s1", asset: "native", amount: "1", walletId: "w_other" }, createToolContext(api2));
    expect(calls2[0]?.body).toEqual({ strategyId: "s1", asset: "native", amount: "1", walletId: "w_other" });
  });
});
