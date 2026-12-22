import { comparePlacements, DEFAULT_PLACEMENT_RULES, type PlacementContext, placementReason, rankPlacements } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

const now = "2026-12-17T20:00:00.000Z";
const ctx: PlacementContext = {
  buyUsd: 50,
  maxFeePct: 2,
  now,
  rules: DEFAULT_PLACEMENT_RULES,
  networkFeeUsd: { solana: 0.001, bsc: 0.01 },
  fundingPct: { solana: 0, bsc: 0.2 },
};
const ranked = rankPlacements(
  [
    {
      chain: "solana",
      address: "Xsc9",
      symbol: "NVDAx",
      issuer: "xstocks",
      kind: "stock",
      verified: true,
      native: true,
      halted: false,
      chainEnabled: true,
      liquidityUsd: 3_900_000,
      quote: { sizeUsd: 100, status: "TRADABLE", oneWayCostPct: 0.3, venue: "jupiter-metis", checkedAt: now },
    },
    {
      chain: "bsc",
      address: "0xa9ee",
      symbol: "NVDAon",
      issuer: "ondo",
      kind: "stock",
      verified: true,
      native: true,
      halted: false,
      chainEnabled: true,
      liquidityUsd: 2_234,
      quote: null,
    },
  ],
  ctx,
);
const options = comparePlacements(ranked, ctx, () => ({ tradability: null, native: true, stock: null, poolsUsd: null, queued: false, position: null }));
const placement = {
  kind: "stock",
  underlying: "NVDA",
  name: "NVIDIA",
  buyUsd: 50,
  rules: DEFAULT_PLACEMENT_RULES,
  options,
  reason: placementReason(options),
  notes: [],
  session: null,
};

describe("recommend_asset_placement", () => {
  it("asks the server with the deposit, and says what is recommended and what fails", async () => {
    const { api, calls } = fakeApi({ "POST /api/assets/placement": { body: placement } });
    const res = await tool("recommend_asset_placement").call(
      { query: "NVDA", buyUsd: 50, depositChain: "solana", depositCoin: "USDC" },
      createToolContext(api),
    );
    expect(calls[0]).toMatchObject({ method: "POST", body: { query: "NVDA", buyUsd: 50, deposit: { chain: "solana", coin: "USDC" } } });
    const text = textOf(res);
    expect(text).toContain("RECOMMENDED «NVDAx» by «xstocks» on solana");
    expect(text).toContain("unknown liquidity");
    expect(text).toContain("unknown assessed");
  });

  it("says why an option loses, how far the best one goes, a stock's premium, a better venue that is off, and the session", async () => {
    const best = {
      ...options[0]!,
      comfortableUsd: 1_000,
      comfortableAtMax: true,
      premiumPct: 0.42,
      session: "closed" as const,
      betterVenue: { venue: "Kyber", gainPct: 0.3 },
    };
    const loser = {
      ...options[1]!,
      state: "fails" as const,
      why: { code: "too_large" as const, usd: 25, pct: null, text: "fills up to $25" },
      queued: true,
      position: 3,
    };
    const { api } = fakeApi({ "POST /api/assets/placement": { body: { ...placement, session: "open", options: [best, loser] } } });
    const text = textOf(await tool("recommend_asset_placement").call({ query: "NVDA", buyUsd: 50 }, createToolContext(api)));
    expect(text).toContain("US stock market now: open");
    expect(text).toContain("comfortable up to at least $1k");
    expect(text).toContain("0.42% above the share price");
    expect(text).toContain("measured with the US market closed");
    expect(text).toContain("«Kyber» would pay 0.30% more, but is turned off here");
    expect(text).toContain("why not: «fills up to $25»");
    expect(text).toContain("waiting for a measurement (3 in the queue)");
  });

  it("is read-only", () => {
    expect(tool("recommend_asset_placement").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});
