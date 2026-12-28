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

describe("browse_assets", () => {
  const option = { issuer: "ondo", chain: "bsc", address: "0x51", symbol: "SLVon", state: "best", costUsd: 0.01, costPct: 0.2, minBuy: null };
  const row = {
    ...{ id: "commodity:silver:SLV", kind: "commodity", theme: "silver", underlying: "silver", underlyingName: "Silver", ticker: "SLV" },
    ...{ name: "iShares Silver Trust", instrument: "fund", fund: "trust", holds: "physical", unit: { of: "share", perToken: null }, leverage: 1 },
    ...{ open: { chain: "bsc", token: "0x51" }, best: option, candidate: option, why: null, options: 3, checkedAt: now, session: "open" },
    ...{ queued: false, position: null, premiumPct: null },
  };
  const minBuy = { usd: 1, venue: "jupiter-order", reason: "r", source: "s", measuredAt: "2026-12-22" };
  const why = { code: "not_measured", usd: null, pct: null, text: "Not assessed yet" };
  const unmeasured = { ...option, chain: "solana", state: "unmeasured", costUsd: null, costPct: null, minBuy };
  const body = {
    ...{ kind: "commodity", theme: null, buyUsd: 5, themes: [{ theme: "silver", count: 2 }], total: 2, session: "open", fundsAsOf: "2026-12-22" },
    rows: [row, { ...row, ticker: "SIL", holds: "miners", best: null, candidate: unmeasured, why, queued: true }],
  };

  it("says what each asset holds and its best option, and never a cost for one not measured", async () => {
    const { api, calls } = fakeApi({ "GET /api/assets/catalog": { body } });
    const text = textOf(await tool("browse_assets").call({ kind: "commodity", buyUsd: 5 }, createToolContext(api)));
    expect(calls[0]!.query).toEqual({ kind: "commodity", buyUsd: "5" });
    expect(text).toMatch(/1 to 2 of 2/);
    expect(text).toMatch(/SLV.*holds it physically; 1 token = an unknown number of share.*best .*ondo.* on bsc 0x51, cost per buy 0\.20%/);
    expect(text).toMatch(/SIL.*miners, not the metal.*no option passes yet.*not_measured.*orders from \$1.*being measured/);
    expect(tool("browse_assets").annotations).toMatchObject({ readOnlyHint: true });
  });
});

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

  it("says of a price-only venue that nothing can be bought there, not that it is off", async () => {
    const option = { ...options[0]!, betterVenue: { venue: "cow", gainPct: null } };
    const { api } = fakeApi({ "POST /api/assets/placement": { body: { ...placement, options: [option] } } });
    const text = textOf(await tool("recommend_asset_placement").call({ query: "KMB", buyUsd: 50 }, createToolContext(api)));
    expect(text).toContain("«cow» quotes this buy, but it is a price only: nothing can be bought there from here");
    expect(text).not.toContain("turned off here");
  });

  it("is read-only", () => {
    expect(Object.keys(tool("recommend_asset_placement").inputSchema)).toContain("kind");
    expect(tool("recommend_asset_placement").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});
