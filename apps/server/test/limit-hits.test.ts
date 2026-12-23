import { describe, expect, it } from "vitest";
import { Execution, type Token } from "@diversify/shared";
import type { SwapQuote } from "../src/chains/types.ts";
import { publicExecution, type ExecutionRow } from "../src/db/store.ts";
import { checkFee, checkQuote } from "../src/engine/buy-checks.ts";

const quote = (over: Partial<SwapQuote> = {}): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: "in",
  assetOut: "out",
  amountIn: 10_000_000n,
  expectedOut: 5_000_000n,
  minOut: 4_950_000n,
  priceImpactBps: 10,
  route: "in → out",
  liquidityUsd: 40_000,
  gasEstimate: null,
  payload: null,
  quotedAt: Date.now(),
  ...over,
});
const deps = (over: Record<string, unknown> = {}) =>
  ({
    prices: { limitValueUsd: async (_c: string, asset: string) => (asset === "in" ? 10 : 9), inConflict: () => false },
    catalog: { stockReference: async () => ({ priceUsd: 190, unitsPerToken: 1 }), referenceFailure: () => null },
    ...over,
  }) as never;
const base = { chain: "ethereum" as const, usdIn: 10, token: null, strategy: null, maxImpactBps: 300, minLiquidityUsd: null };

describe("a refusal by a limit says which limit, what was measured and what is allowed", () => {
  it("price impact", async () => {
    const v = await checkQuote(deps(), { ...base, quote: quote({ priceImpactBps: 512 }) });
    const limitHit = { kind: "price_impact", measured: 5.12, limit: 3, unit: "pct" };
    expect(v).toMatchObject({ ok: false, limitHit, hold: { detail: { limitHit } } });
  });

  it("the aggregator's price against ours", async () => {
    const v = await checkQuote(deps(), { ...base, quote: quote({ dex: "jupiter" }) });
    expect(v).toMatchObject({ ok: false, limitHit: { kind: "own_price", measured: 10, limit: 3, unit: "pct" } });
  });

  it("pool size, in dollars", async () => {
    const v = await checkQuote(deps(), { ...base, minLiquidityUsd: 50_000, quote: quote() });
    expect(v).toMatchObject({ ok: false, limitHit: { kind: "liquidity", measured: 40_000, limit: 50_000, unit: "usd" } });
  });

  it("the premium of a stock", async () => {
    const token = { address: "out", decimals: 8, assetClass: "stock", stock: { ticker: "IBM", halted: false } } as unknown as Token;
    const v = await checkQuote(deps(), { ...base, token, maxPremiumPct: 2, quote: quote() });
    expect(v).toMatchObject({ ok: false, code: "premium", limitHit: { kind: "stock_premium", measured: 5.26, limit: 2, unit: "pct" } });
  });

  it("the network fee, as a share of the buy", async () => {
    const driver = { estimateSwapFee: async () => 1n } as never;
    const v = await checkFee(deps({ prices: { valueUsd: async () => 0.5 } }), {
      chain: "solana",
      driver,
      level: "economy",
      assetIn: "in",
      vault: false,
      maxFeePct: 2,
      usdIn: 10,
    });
    expect(v).toMatchObject({ ok: false, limitHit: { kind: "network_fee", measured: 5, limit: 2, unit: "pct" } });
  });
});

describe("the public view of an execution", () => {
  const row = (over: Partial<ExecutionRow>): ExecutionRow =>
    ({
      status: "pending",
      kind: "auto_buy",
      error: null,
      attempts: 1,
      txs: [],
      params: {},
      quote: null,
      nextAttemptAt: 0,
      notBefore: null,
      ...over,
    }) as ExecutionRow;
  const hit = { kind: "slippage", measured: null, limit: 1, unit: "pct" };

  it("carries the limit it ran into and how it is being tried again", () => {
    const e = publicExecution(row({ params: { limitHit: hit, marketRetry: { count: 2, until: 60_000 } }, nextAttemptAt: 30_000 }));
    expect(e.limitHit).toEqual(hit);
    expect(e.retry).toEqual({ count: 2, nextAt: "1970-01-01T00:00:30.000Z", until: "1970-01-01T00:01:00.000Z" });
    expect(Execution.shape.retry.parse(e.retry)).toEqual(e.retry);
  });

  it("says neither once it is confirmed", () => {
    const e = publicExecution(row({ status: "confirmed", params: { limitHit: hit, marketRetry: { count: 2, until: 60_000 } } }));
    expect(e).toMatchObject({ limitHit: null, retry: null });
  });
});
