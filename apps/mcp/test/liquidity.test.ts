import { liquidityProfile, type LiquidityAnswer, type Tradability } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liquidityText } from "../src/asset-tools.ts";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

const NOW = "2026-12-17T22:00:00.000Z";
const NVDAX = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
type Size = Tradability["sizes"][number];
const size = (usd: number, roundTripCostPct: number): Size => ({
  usd,
  amountIn: String(usd * 1_000_000),
  status: "TRADABLE",
  reason: null,
  buy: { source: "jupiter-metis", router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null },
  sell: null,
  alternatives: [],
  roundTripCostPct,
  referenceDeviationPct: null,
});
const measured: Tradability = {
  chain: "solana",
  token: NVDAX,
  symbol: "NVDAx",
  quoteAsset: "usdc",
  checkedAt: "2026-12-17T20:00:00.000Z",
  sizes: [size(10, 0.02), size(100, 0.02), size(1_000, 0.08), size(10_000, 0.18)],
  maxTradableUsd: 10_000,
  status: "TRADABLE",
};
const profile = liquidityProfile("solana", NVDAX, measured, { now: NOW, buyUsd: 100, market: { poolsUsd: 3_900_000, volume24hUsd: 120_000 } });
const unmeasured = liquidityProfile("solana", "So11111111111111111111111111111111111111112", null, { now: NOW });
const answer: LiquidityAnswer = {
  profiles: [
    { ...profile, queued: false, wait: null },
    { ...unmeasured, queued: true, wait: null },
  ],
  pending: 3,
};

afterEach(() => vi.useRealTimers());

describe("get_liquidity", () => {
  it("posts the tokens and check flag, and says per token the grade, cost, comfortable and tested sizes, context, age and queued", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) });
    const { api, calls } = fakeApi({ "POST /api/liquidity": { body: answer } });
    const res = await tool("get_liquidity").call({ tokens: [{ chain: "solana", address: NVDAX, buyUsd: 100 }], check: false }, createToolContext(api));
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/liquidity",
      body: { tokens: [{ chain: "solana", address: NVDAX, buyUsd: 100 }], check: false },
    });
    const text = textOf(res);
    expect(text).toContain(`solana ${NVDAX}: DEEP`);
    expect(text).toContain("a buy of $100 costs 0.01% one way");
    expect(text).toContain("comfortable up to $10k");
    expect(text).toContain("tested up to $10k");
    expect(text).toContain("pools $3.9M, 24h volume $120k");
    expect(text).toContain("measured 2 h ago");
    expect(text).toContain("UNKNOWN");
    expect(text).toContain("never measured; queued for a measurement");
    expect(text).toContain("3 measurements waiting in the queue");
  });

  it("leaves check out of the request when not given (the server's default queues)", async () => {
    const { api, calls } = fakeApi({ "POST /api/liquidity": { body: answer } });
    await tool("get_liquidity").call({ tokens: [{ chain: "solana", address: NVDAX }] }, createToolContext(api));
    expect(calls[0]?.body).toEqual({ tokens: [{ chain: "solana", address: NVDAX }] });
  });

  it("is read-only", () => {
    expect(tool("get_liquidity").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("an old measurement is said to be too old, and a token that isn't comfortable says so", () => {
    const old = liquidityProfile("solana", NVDAX, { ...measured, sizes: [size(10, 4)] }, { now: "2026-12-20T22:00:00.000Z" });
    const text = liquidityText({ profiles: [{ ...old, queued: false, wait: null }], pending: 0 }, Date.parse("2026-12-20T22:00:00.000Z"));
    expect(text).toContain("measured 3 days ago (too old to grade)");
    expect(text).toContain("not comfortable even at the smallest size");
    expect(text).not.toContain("waiting in the queue");
  });
});
