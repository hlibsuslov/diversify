import { UNTRUSTED_NOTE } from "../src/format.ts";
import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

/** One-time runs through MCP: each answer carries what the next step needs; refusals are codes with a next action. */

const readiness = { strategyId: "s1", potReason: "The pot is empty", funds: [], assets: [], groups: [] };
const preflight = {
  strategyId: "s1",
  chain: "solana",
  tradingMode: "paper",
  signs: false,
  killSwitch: false,
  vaultUnlocked: false,
  chainHealthy: true,
  chainError: null,
  wallet: { id: "w1", address: "So1" },
  funding: [{ asset: "USDT", symbol: "USDT", decimals: 6, balance: "3800000", reserved: "0", available: "3800000", availableUsd: 3.8 }],
  readiness,
  blockers: [{ code: "vault_locked", message: "The vault is locked", nextAction: "The owner unlocks the vault in the panel." }],
};
const run = {
  id: "r1",
  strategyId: "s1",
  status: "planned",
  planHash: "a".repeat(64),
  bounds: { asset: "USDT", amount: "3800000", tokens: ["AAPL", "INTU"], maxFeesUsd: 0.01, mode: "live", expiresAt: "2026-12-16T15:10:00.000Z" },
  legs: [
    { token: "AAPL", symbol: "AAPLx", amountIn: "190000", usdValue: 0.19, action: "buy", reason: null, expectedOut: "95000", priceImpactBps: 12 },
    {
      token: "NOW",
      symbol: "NOWx",
      amountIn: "190000",
      usdValue: 0.19,
      action: "kept",
      reason: "can't be bought right now",
      expectedOut: null,
      priceImpactBps: null,
    },
  ],
  feeEstimateUsd: 0.008,
  preflight: { ...preflight, blockers: [] },
  batchId: null,
  error: null,
  report: null,
  createdAt: "2026-12-16T15:00:00.000Z",
  updatedAt: "2026-12-16T15:00:00.000Z",
};

describe("one-time run tools", () => {
  it("preflight_strategy lists the free balances and every blocker with its next action", async () => {
    const { api } = fakeApi({ "GET /api/strategies/s1/preflight": { body: preflight } });
    const result = await tool("preflight_strategy").call({ strategyId: "s1" }, createToolContext(api));
    const text = textOf(result);
    expect(text).toContain("vault LOCKED");
    expect(text).toContain("3800000 base units free ($3.80)");
    expect(text).toContain("- vault_locked: «The vault is locked». Next: The owner unlocks the vault in the panel.");
  });

  it("prepare_run returns the plan, its bounds and hash, and says what to do next (live needs the acknowledgement)", async () => {
    const { api, calls } = fakeApi({ "POST /api/runs": { body: run } });
    const result = await tool("prepare_run").call({ strategyId: "s1", asset: "USDT", amount: "max" }, createToolContext(api));
    expect(calls[0]?.body).toEqual({ strategyId: "s1", asset: "USDT", amount: "max" });
    const text = textOf(result);
    expect(text).toContain(`planHash: ${"a".repeat(64)}`);
    expect(text).toContain("- buy «AAPLx»: 190000 base units ($0.19), impact 0.12%");
    expect(text).toContain("- KEPT «NOWx»");
    expect(text).toContain("acknowledgeLive true (LIVE: real funds)");
    expect(result.structuredContent).toEqual({ run, untrusted: UNTRUSTED_NOTE });
  });

  it("execute_run passes a plan_changed refusal on as a code with the next action, never as done", async () => {
    const { api } = fakeApi({
      "POST /api/runs/r1/execute": {
        status: 409,
        body: {
          error: "plan_changed",
          message: "The confirmed plan no longer holds: fees rose",
          nextAction: "Prepare a new run (prepare_run) and ask the owner to confirm it.",
        },
      },
    });
    const result = await tool("execute_run").call({ runId: "r1" }, createToolContext(api));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      error: {
        code: "plan_changed",
        dvfCode: null,
        kind: "rejected",
        category: "state",
        status: 409,
        message: "Request rejected (409): The confirmed plan no longer holds: fees rose",
        retryable: false,
        nextAction: "Prepare a new run (prepare_run) and ask the owner to confirm it.",
        nextRetryAt: null,
      },
    });
    expect(textOf(result)).toContain("Next: Prepare a new run");
  });

  it("get_run_status reports each buy, its transaction, and what went back to the pot", async () => {
    const report = {
      done: true,
      confirmed: 1,
      spent: "190000",
      returnedToPot: "190000",
      inFlight: "0",
      feesUsd: 0.004,
      legs: [
        {
          executionId: "e1",
          token: "AAPL",
          symbol: "AAPLx",
          status: "confirmed",
          amountIn: "190000",
          actualOut: "95000",
          txHash: "0xabc",
          feeUsd: 0.004,
          error: null,
        },
        {
          executionId: "e2",
          token: "INTU",
          symbol: "INTUx",
          status: "skipped",
          amountIn: "190000",
          actualOut: null,
          txHash: null,
          feeUsd: null,
          error: "Deferred: not tradable",
        },
      ],
    };
    const { api } = fakeApi({ "GET /api/runs/r1": { body: { ...run, status: "done", batchId: "b1", report } } });
    const text = textOf(await tool("get_run_status").call({ runId: "r1" }, createToolContext(api)));
    expect(text).toContain("Report: 1 confirmed, spent 190000, returned to the pot 190000, in flight 0");
    expect(text).toContain("- «AAPLx»: confirmed tx 0xabc");
    expect(text).toContain("- «INTUx»: skipped; «Deferred: not tradable»");
  });
});

describe("preview_batch shows the executor's verdict and every cost", () => {
  it("marks a leg the executor would hold back, and splits fees spent from rent locked", async () => {
    const { strategyFixture } = await import("./helpers.ts");
    const preview = {
      basketId: "b1",
      totalUsd: 0.38,
      feeEstimateUsd: 0.002,
      legs: [
        {
          assetIn: "native",
          assetOut: "INTU",
          symbolOut: "INTUx",
          amountIn: "1000",
          usdValue: 0.19,
          targetWeightBps: 500,
          currentWeightBps: null,
          quote: null,
          error: null,
          check: { ok: false, code: "no_reference_price", reason: "INTU: no reference share price to check the premium" },
        },
      ],
      costs: {
        swaps: 1,
        networkFeeNative: "15000",
        networkFeeUsd: 0.003,
        baseFeePerSwapNative: "5000",
        priorityFeePerSwapNative: "10000",
        feeEstimateStale: false,
        rentNative: "2039280",
        rentUsd: 0.41,
        newAccounts: 1,
        reserveNative: "20000000",
        nativeBalance: "20000000",
        nativeShortfall: "0",
      },
    };
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: { ...strategyFixture(), chain: "ethereum" } },
      "POST /api/strategies/s1/preview": { body: preview },
    });
    const text = textOf(await tool("preview_batch").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("executor would NOT buy it now: no_reference_price");
    expect(text).toMatch(/network fees .* spent \(per swap: base .* \+ priority .*\)/);
    expect(text).toMatch(/Account rent .* for 1 new token account\(s\): a deposit, refundable/);
  });
});
