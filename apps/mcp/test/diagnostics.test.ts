import { UNTRUSTED_NOTE } from "../src/format.ts";
import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

/** Diagnostics tools: read-only views of readiness, tokens set aside, the books and the providers. */

const readiness = {
  strategyId: "s1",
  potReason: null,
  funds: [{ asset: "mUSD", available: "1140000", reserved: "0" }],
  groups: [{ state: "no_route", count: 1, symbols: ["INTUx"], kept: true, nextCheckAt: "2026-12-16T16:00:00.000Z" }],
  assets: [
    {
      token: "INTU",
      symbol: "INTUx",
      weightBps: 500,
      state: "no_route",
      reason: "the token is not tradable: TOKEN_NOT_TRADABLE",
      plannedUsd: null,
      rentNative: null,
      nextCheckAt: "2026-12-16T16:00:00.000Z",
      owedUsd: 0.19,
      kept: [{ asset: "mUSD", amount: "190000" }],
      reference: null,
      lastExecution: { id: "e1", status: "skipped", error: "Deferred", at: "2026-12-16T15:00:00.000Z" },
      minimum: {
        technicalUsd: 0.2,
        economicUsd: 0.4,
        reservedUsd: 0.19,
        missingUsd: 0.21,
        reason: "$0.19 is kept for it; a buy needs $0.40, $0.21 more",
      },
      boughtAs: "INTU2",
    },
    {
      token: "AAPL",
      symbol: "AAPLx",
      weightBps: 500,
      state: "ready",
      reason: null,
      plannedUsd: 0.06,
      rentNative: null,
      nextCheckAt: null,
      owedUsd: null,
      kept: [],
      reference: { priceUsd: 200, source: "xstocks", quoteTime: null, fetchedAt: "2026-12-16T15:00:00.000Z" },
      lastExecution: null,
    },
  ],
};

describe("diagnostics tools", () => {
  it("get_strategy_readiness lists every token's state, its reason and reference, and the funds", async () => {
    const { api, calls } = fakeApi({ "GET /api/strategies/s1/readiness": { body: readiness } });
    const result = await tool("get_strategy_readiness").call({ strategyId: "s1" }, createToolContext(api));
    expect(result.isError).toBeUndefined();
    expect(calls[0]?.path).toBe("/api/strategies/s1/readiness");
    const text = textOf(result);
    expect(text).toContain("«INTUx» 5.00%: no_route; «the token is not tradable: TOKEN_NOT_TRADABLE»; next check 2026-12-16T16:00:00.000Z; owed $0.19");
    expect(text).toContain("«AAPLx» 5.00%: ready; $0.06 planned; reference $200.00 from xstocks (quoted time unknown, fetched 2026-12-16T15:00:00.000Z)");
    expect(text).toContain("bought as its alternative INTU2");
    expect(text).toContain("minimum: «$0.19 is kept for it; a buy needs $0.40, $0.21 more» (technical $0.2000)");
    expect(text).toContain("mUSD: available 1140000, reserved 0");
    expect(text).toContain("1 token(s) no_route, their money kept, next check 2026-12-16T16:00:00.000Z: «INTUx»");
    expect(result.structuredContent).toEqual({ readiness, untrusted: UNTRUSTED_NOTE });
  });

  it("list_unavailable_tokens shows only the tokens set aside", async () => {
    const row = {
      chain: "solana",
      asset: "INTU",
      symbol: "INTUx",
      reasonCode: "not_tradable",
      reason: "TOKEN_NOT_TRADABLE",
      errorClass: "asset",
      failures: 2,
      lastFailureAt: null,
      lastSuccessAt: null,
    };
    const { api } = fakeApi({
      "GET /api/diagnostics/assets": {
        body: [
          { ...row, state: "unavailable", nextCheckAt: "2026-12-16T18:00:00.000Z" },
          { ...row, asset: "AAPL", symbol: "AAPLx", state: "available", nextCheckAt: null },
        ],
      },
    });
    const text = textOf(await tool("list_unavailable_tokens").call({}, createToolContext(api)));
    expect(text).toContain("solana «INTUx»: not_tradable (asset), 2 in a row, next check 2026-12-16T18:00:00.000Z");
    expect(text).not.toContain("AAPLx");
  });

  it("get_reconciliation reports the books and the dry-run plan, and never posts a repair", async () => {
    const { api, calls } = fakeApi({
      "GET /api/diagnostics/reconciliation": {
        body: {
          generatedAt: "2026-12-16T15:00:00.000Z",
          balanced: false,
          wallets: [],
          strategies: [
            {
              strategyId: "s1",
              name: "Tech Future 20",
              chain: "solana",
              walletId: "w1",
              balanced: false,
              orphans: [],
              uncertain: [],
              assets: [
                {
                  asset: "USDT",
                  deposited: "3800000",
                  available: "3169798",
                  ignored: "0",
                  spent: "0",
                  inFlight: "0",
                  cashKept: "0",
                  unbacked: "0",
                  orphaned: "630202",
                  returned: "0",
                  transferredIn: "0",
                  transferredOut: "0",
                  released: "0",
                  unexplained: "0",
                },
              ],
            },
          ],
        },
      },
      "GET /api/diagnostics/reconciliation/repair-plan": { body: { dryRun: true, items: [], skipped: [], applied: 0 } },
    });
    const text = textOf(await tool("get_reconciliation").call({ onchain: true }, createToolContext(api)));
    expect(text).toContain("Books NOT balanced");
    expect(text).toContain("USDT: deposited 3800000, available 3169798, spent 0, in flight 0, cash 0, unbacked 0, orphaned 630202, unexplained 0");
    expect(calls[0]?.query).toEqual({ onchain: "true" });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("get_provider_status shows each provider's state", async () => {
    const { api } = fakeApi({
      "GET /api/diagnostics/providers": {
        body: [
          {
            id: "rpc:solana:0",
            kind: "rpc",
            label: "rpc.example",
            configured: true,
            state: "open",
            consecutiveFailures: 3,
            lastError: "HTTP 429",
            lastSuccessAt: null,
            openUntil: "2026-12-16T15:01:00.000Z",
          },
        ],
      },
    });
    const text = textOf(await tool("get_provider_status").call({}, createToolContext(api)));
    expect(text).toContain("rpc «rpc.example»: open, 3 failure(s) in a row, skipped until 2026-12-16T15:01:00.000Z; last error «HTTP 429»");
  });
});
