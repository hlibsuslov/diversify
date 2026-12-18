import { UNTRUSTED_NOTE } from "../src/format.ts";
import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

/** Replanning through MCP: the state as codes, a dry run by default. */

const state = {
  strategyId: "s1",
  checkedAt: "2026-12-19T15:00:00.000Z",
  configurationVersion: 2,
  configFingerprint: "abcd1234abcd1234",
  lifecycle: "paused",
  enabled: false,
  funds: [
    {
      asset: "USDT",
      symbol: "USDT",
      decimals: 6,
      total: "3800000",
      available: "3800000",
      reserved: "0",
      staleReserved: "3800000",
      unsignedBuys: "0",
      pendingSettlement: "0",
    },
  ],
  totalUsd: 3.8,
  availableUsd: 3.8,
  reservedUsd: 0,
  pendingSettlementUsd: 0,
  stalePlans: 4,
  requiresReplanning: true,
  canExecuteNow: false,
  blockingReasons: ["STALE_PLAN", "MARKET_CLOSED", "STRATEGY_DISABLED"],
  waitingReason: "Waiting for the US market session",
  nextCheckAt: "2026-12-21T14:30:00.000Z",
  nextAction: "REPLAN",
};

describe("replanning tools", () => {
  it("inspect_strategy_state gives the money per bucket and what to do as codes", async () => {
    const { api } = fakeApi({ "GET /api/strategies/s1/plan-state": { body: state } });
    const result = await tool("inspect_strategy_state").call({ strategyId: "s1" }, createToolContext(api));
    const text = textOf(result);
    expect(text).toContain("Configuration v2");
    expect(text).toContain("available 3800000 (of it from stale plans 3800000)");
    expect(text).toContain("[STALE_PLAN, MARKET_CLOSED, STRATEGY_DISABLED]");
    expect(text).toContain("Next action: REPLAN.");
    expect(result.structuredContent).toEqual({ state, untrusted: UNTRUSTED_NOTE });
  });

  it("replan_strategy is a dry run unless asked, and says what it would retire", async () => {
    const result = {
      strategyId: "s1",
      dryRun: true,
      configurationVersion: 2,
      configFingerprint: "abcd1234abcd1234",
      staleBuys: [],
      staleReservations: [{ creditId: "c1", token: "MSFTx", asset: "USDT", amount: "950000" }],
      inFlight: [],
      cooldownCleared: false,
      state,
    };
    const { api, calls } = fakeApi({ "POST /api/strategies/s1/replan": { body: result } });
    const text = textOf(await tool("replan_strategy").call({ strategyId: "s1" }, createToolContext(api)));
    expect(calls[0]!.body).toEqual({ dryRun: true });
    expect(text).toContain("Dry run: 0 unsigned buy(s) and 1 reservation(s) of earlier plans would be retired");

    const { api: api2, calls: calls2 } = fakeApi({ "POST /api/strategies/s1/replan": { body: { ...result, dryRun: false, cooldownCleared: true } } });
    const done = textOf(await tool("replan_strategy").call({ strategyId: "s1", dryRun: false }, createToolContext(api2)));
    expect(calls2[0]!.body).toEqual({ dryRun: false });
    expect(done).toContain("Retired 0 unsigned buy(s) and 1 reservation(s)");
    expect(done).toContain("retry-storm pause of the old plan was lifted");
  });

  it("preview_batch reports a closed market as waiting, with the codes and the next check", async () => {
    const strategy = (await import("./helpers.ts")).strategyFixture({ chain: "ethereum" });
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: strategy },
      "POST /api/strategies/s1/preview": {
        body: {
          basketId: "b1",
          totalUsd: 3.8,
          feeEstimateUsd: null,
          legs: [],
          costs: null,
          status: "waiting",
          waitingReason: "Waiting for the US market session",
          blockingReasons: ["MARKET_CLOSED"],
          nextCheckAt: "2026-12-21T14:30:00.000Z",
          configurationVersion: 2,
        },
      },
    });
    const text = textOf(await tool("preview_batch").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("Status: WAITING — «Waiting for the US market session» [MARKET_CLOSED]; next check 2026-12-21T14:30:00.000Z; configuration v2");
  });
});

describe("withdrawal and RPC state", () => {
  const execution = (over: Record<string, unknown>) => ({
    id: "e1",
    kind: "withdraw",
    mode: "live",
    status: "failed",
    chain: "solana",
    walletId: "w1",
    depositId: null,
    strategyId: null,
    batchId: null,
    parentId: null,
    assetIn: "GOOGLx",
    assetOut: null,
    amountIn: "85540",
    expectedOut: null,
    minOut: null,
    actualOut: null,
    toAddress: "Cold1111",
    dex: null,
    route: null,
    priceImpactBps: null,
    usdValue: null,
    txHash: null,
    feeNative: null,
    feeUsd: null,
    error: "The RPC provider is rate limiting requests; checking again in 30 s.",
    attempts: 5,
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:05:00.000Z",
    phase: "FAILED",
    transactionSubmitted: false,
    fundsStatus: "NOT_SENT",
    errorCode: "RPC_RATE_LIMITED",
    errorDetail: "Solana RPC HTTP 429",
    groupId: "send-1234",
    ...over,
  });

  it("get_transfer_status: one operation, each asset's phase, where the funds are, the error as a code", async () => {
    const { api } = fakeApi({
      "GET /api/withdrawals/send-1234": {
        body: {
          groupId: "send-1234",
          total: 2,
          transferred: 1,
          inFlight: 0,
          failed: 1,
          waiting: 0,
          items: [
            execution({
              id: "e0",
              assetIn: "AMZNx",
              status: "confirmed",
              phase: "CONFIRMED",
              fundsStatus: "TRANSFERRED",
              txHash: "sig1",
              error: null,
              errorCode: null,
            }),
            execution({}),
          ],
        },
      },
    });
    const text = textOf(await tool("get_transfer_status").call({ groupId: "send-1234" }, createToolContext(api)));
    expect(text).toContain("1 of 2 transferred");
    expect(text).toContain("AMZNx 85540 (base units): CONFIRMED, funds TRANSFERRED, tx sig1");
    expect(text).toContain("GOOGLx 85540 (base units): FAILED, funds NOT_SENT, RPC_RATE_LIMITED");
    expect(text).not.toMatch(/npx|8100002/);
  });

  it("get_provider_status shows each RPC endpoint's condition and capabilities", async () => {
    const { api } = fakeApi({
      "GET /api/diagnostics/providers": {
        body: [
          {
            id: "rpc:solana:0",
            kind: "rpc",
            label: "api.mainnet-beta.solana.com",
            configured: true,
            state: "degraded",
            consecutiveFailures: 2,
            lastError: "access denied (HTTP 403) for getSignaturesForAddress",
            lastSuccessAt: null,
            openUntil: null,
            condition: "access_denied",
            capabilities: { read: "ok", history: "access_denied", transactions: "unknown", send: "unknown" },
            rateLimitedUntil: null,
            deniedMethods: ["getSignaturesForAddress"],
          },
        ],
      },
    });
    const text = textOf(await tool("get_provider_status").call({}, createToolContext(api)));
    expect(text).toContain("access_denied (read ok, history access_denied, transactions unknown, send unknown)");
    expect(text).toContain("denied: getSignaturesForAddress");
  });
});

describe("primary wallet and residuals", () => {
  it("get_primary_wallet lists the set ones and suggestions the owner has to confirm", async () => {
    const { api } = fakeApi({
      "GET /api/primary-wallets": {
        body: {
          primary: [{ chain: "solana", kind: "wallet", walletId: "w1", address: "So1", label: "Main", setAt: "2026-12-14T10:00:00.000Z" }],
          suggestions: [
            { chain: "ethereum", walletId: "w2", address: "0xabc", label: "ETH deposits", reason: "a wallet with its key here that no strategy runs on" },
          ],
        },
      },
    });
    const text = textOf(await tool("get_primary_wallet").call({}, createToolContext(api)));
    expect(text).toContain("solana: «Main» So1 (wallet");
    expect(text).toContain("ethereum: none set; suggested «ETH deposits» 0xabc");
  });

  it("list_wallet_residuals separates pots, in-flight and free money", async () => {
    const { api } = fakeApi({
      "GET /api/wallets/w1/residuals": {
        body: {
          walletId: "w1",
          checkedAt: "2026-12-14T10:00:00.000Z",
          assets: [
            {
              asset: "USDT",
              symbol: "USDT",
              decimals: 6,
              balance: "10000000",
              claimedByPots: "5000000",
              inFlight: "0",
              free: "5000000",
              usdValue: 10,
              strategies: [{ strategyId: "s1", name: "B", lifecycle: "active", amount: "5000000" }],
            },
          ],
        },
      },
    });
    const text = textOf(await tool("list_wallet_residuals").call({ walletId: "w1" }, createToolContext(api)));
    expect(text).toContain("balance 10000000, claimed by pots 5000000, in flight 0, free 5000000");
    expect(text).toContain("«B» (active) 5000000");
  });
});

describe("coverage", () => {
  it("get_coverage summarises each chain's latest benchmark and names chains without one", async () => {
    const report = {
      id: "r1",
      chain: "solana",
      startedAt: "2026-12-14T00:00:00.000Z",
      finishedAt: "2026-12-14T00:40:00.000Z",
      options: { chain: "solana", assetClass: "stock", sample: 120, seed: 20261214, sizesUsd: [1, 10, 100] },
      catalog: [{ provider: "xstocks", tokens: 1542, withPrice: 300, withLiquidityData: 80, withIcon: 1500 }],
      sampled: 120,
      bySize: [{ usd: 10, counts: { TRADABLE: 2, TRADABLE_WITH_LIMITS: 1, NO_BUY_ROUTE: 107 }, usable: 3, medianRoundTripPct: 89.6 }],
      betterElsewhere: 4,
      usable: [{ token: "COIN", symbol: "COINx", maxTradableUsd: 100 }],
      errors: 0,
    };
    const { api } = fakeApi({
      "GET /api/capabilities": {
        body: {
          chains: [
            { chain: "solana", enabled: true, venues: [] },
            { chain: "ethereum", enabled: true, venues: [] },
          ],
          referencePrices: [],
          issuers: [],
          features: [],
        },
      },
      "GET /api/benchmarks/solana": { body: [report] },
      "GET /api/benchmarks/ethereum": { body: [] },
    });
    const text = textOf(await tool("get_coverage").call({}, createToolContext(api)));
    expect(text).toContain("120 of 1542 catalog tokens quoted");
    expect(text).toContain("$10.00: 3 usable");
    expect(text).toContain("«COINx» (up to $100.00)");
    expect(text).toContain("No benchmark yet for: ethereum");
  });
});
