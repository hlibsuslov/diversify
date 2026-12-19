import { DEFAULT_CROSS_CHAIN, type ChainKey, type Tradability } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { type BridgeInfo, type ChainCosts, type PlanInputs, type PlanRep, planRoutes } from "../../src/engine/crosschain.ts";

// The edges of the comparison: what a missing or odd figure does to a route. The main behaviour is in planner.test.ts.

const NOW = "2026-12-14T12:00:00.000Z";
const EXEC: BridgeInfo["support"] = { supported: true, executable: true, reason: null };
type Size = Tradability["sizes"][number];

const size = (over: Partial<Size> = {}): Size => ({
  usd: 100,
  amountIn: "100000000",
  status: "TRADABLE",
  reason: null,
  buy: { source: "x", router: null, executable: true, amountOut: "1", priceImpactBps: 100, error: null },
  sell: null,
  alternatives: [],
  roundTripCostPct: 2,
  referenceDeviationPct: null,
  ...over,
});
const assessment = (chain: ChainKey, sizes: Size[], checkedAt = NOW): Tradability => ({
  chain,
  token: "t",
  symbol: null,
  quoteAsset: "usdc",
  checkedAt,
  status: "TRADABLE",
  maxTradableUsd: 100,
  sizes,
});
const rep = (chain: ChainKey, address: string, over: Partial<PlanRep> = {}): PlanRep => ({
  chain,
  address,
  symbol: address.toUpperCase(),
  provider: "xstocks",
  halted: false,
  tradability: assessment(chain, [size()]),
  requested: true,
  ...over,
});
const fees = (swap: number | null, approval: number | null = 0, enabled = true): ChainCosts => ({ enabled, swapFeeUsd: swap, approvalFeeUsd: approval });
const inputs = (over: Partial<PlanInputs> = {}): PlanInputs => ({
  now: NOW,
  sourceChain: "ethereum",
  amountUsd: 100,
  speed: "standard",
  settings: { ...DEFAULT_CROSS_CHAIN, enabled: true },
  underlying: null,
  reps: [rep("ethereum", "tok")],
  freeStableUsd: null,
  holdings: [],
  costs: { ethereum: fees(0.1, 0.1), bsc: fees(0.01, 0.01) },
  bridges: {},
  notes: [],
  ...over,
});
const local = (over: Partial<PlanInputs> = {}) => planRoutes(inputs(over)).options.find((o) => o.kind === "local_buy")!;

describe("what a price figure does to a local route", () => {
  it("uses the largest assessed size, with a risk, when the amount is above every one", () => {
    const o = local({ amountUsd: 5_000, reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ usd: 10 }), size({ usd: 100 })]) })] });
    expect(o.feasible).toBe(true);
    expect(o.risks.join(" ")).toMatch(/Assessed at \$100\.00, below \$5000\.00/);
  });

  it("picks the smallest size that covers the amount", () => {
    const o = local({
      amountUsd: 50,
      reps: [
        rep("ethereum", "tok", {
          tradability: assessment("ethereum", [
            size({ usd: 100, roundTripCostPct: 4 }),
            size({ usd: 10, roundTripCostPct: 1 }),
            size({ usd: 50, roundTripCostPct: 2 }),
          ]),
        }),
      ],
    });
    expect(o.costs.find((c) => c.code === "price_impact")!.usd).toBeCloseTo(0.5, 4); // the $50 size: a 2% round trip, halved, of $50
  });

  it("says a tradable-with-limits token is a thin market, and an old assessment is old", () => {
    const o = local({
      reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ status: "TRADABLE_WITH_LIMITS" })], "2026-12-13T01:00:00.000Z") })],
    });
    expect(o.feasible).toBe(true);
    expect(o.risks.join(" ")).toMatch(/thin market/);
    expect(o.risks.join(" ")).toMatch(/from 2026-12-13 01:00 UTC is old/);
  });

  it("blocks a size that is not tradable, with the venue's reason when there is one", () => {
    const withReason = local({
      reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ status: "EXCESSIVE_PRICE_IMPACT", reason: "impact 40%" })]) })],
    });
    expect(withReason.blockers[0]).toBe("EXCESSIVE_PRICE_IMPACT: impact 40% (assessed at $100.00)");
    const without = local({ reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ status: "NO_BUY_ROUTE", reason: null })]) })] });
    expect(without.blockers[0]).toBe("NO_BUY_ROUTE (assessed at $100.00)");
  });

  it("falls back to the quoted impact when there is no round trip, and asks for an assessment when there is neither", () => {
    const viaImpact = local({
      reps: [
        rep("ethereum", "tok", {
          tradability: assessment("ethereum", [
            size({ roundTripCostPct: null, buy: { source: "x", router: null, executable: true, amountOut: "1", priceImpactBps: 200, error: null } }),
          ]),
        }),
      ],
    });
    expect(viaImpact.costs.find((c) => c.code === "price_impact")!.usd).toBeCloseTo(2, 4); // 2% of $100
    const neither = local({ reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ roundTripCostPct: null, buy: null })]) })] });
    expect(neither).toMatchObject({ feasible: false, needs: ["get_tradability ethereum tok"] });
    const noSizes = local({ reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", []) })] });
    expect(noSizes.blockers[0]).toMatch(/Not assessed yet/);
  });

  it("is not feasible when a network fee can't be estimated, or the chain is disabled", () => {
    expect(local({ costs: { ethereum: fees(null, 0.1) } }).blockers.join(" ")).toMatch(/network fee of Ethereum can't be estimated/);
    expect(local({ costs: { ethereum: fees(0.1, null) } }).feasible).toBe(false);
    const off = local({ costs: { ethereum: fees(0.1, 0.1, false) } });
    expect(off.blockers.join(" ")).toMatch(/Ethereum is disabled on this server/);
    expect(local({ costs: {} }).feasible).toBe(false);
  });

  it("names a token by its address and an unknown issuer generically", () => {
    const o = planRoutes(
      inputs({
        reps: [rep("ethereum", "asked", { symbol: null }), rep("ethereum", "other", { symbol: null, provider: null, requested: false })],
      }),
    );
    expect(o.options[0]!.label).toBe("Buy asked on Ethereum");
    expect(o.options[1]!.label).toBe("Buy other (another issuer) on Ethereum instead");
  });

  it("treats a halted token as not buyable", () => {
    expect(local({ reps: [rep("ethereum", "tok", { halted: true })] }).blockers[0]).toMatch(/halted trading/);
  });
});

describe("what a missing figure does to a bridge route", () => {
  const withBridge = (info: BridgeInfo | undefined, over: Partial<PlanInputs> = {}) =>
    planRoutes(
      inputs({
        reps: [rep("ethereum", "tok", { tradability: null }), rep("bsc", "tok-bsc")],
        bridges: info ? { "ethereum>bsc": info } : {},
        ...over,
      }),
    ).options.find((o) => o.kind === "bridge_then_buy")!;

  it("says there is no bridge information when the pair was never looked at", () => {
    expect(withBridge(undefined)).toMatchObject({ feasible: false, blockers: ["No bridge information for this pair"] });
  });

  it("gives the reasons it has, or a plain one when it has none", () => {
    expect(withBridge({ support: { supported: false, executable: false, reason: null }, feeBps: null, timeSec: null, error: null }).blockers[0]).toBe(
      "No route",
    );
    expect(withBridge({ support: EXEC, feeBps: null, timeSec: null, error: null }).blockers[0]).toBe("Circle's transfer fee couldn't be read");
    expect(withBridge({ support: EXEC, feeBps: null, timeSec: null, error: "Circle is down" }).blockers[0]).toBe("Circle is down");
  });

  it("is not feasible when the source chain is disabled, and uses the chain's own wait when Circle's time is unknown", () => {
    const b = withBridge({ support: EXEC, feeBps: 0, timeSec: null, error: null }, { costs: { ethereum: fees(0.1, 0.1, false), bsc: fees(0.01, 0.01) } });
    expect(b.feasible).toBe(false);
    const ok = withBridge({ support: EXEC, feeBps: 0, timeSec: null, error: null });
    expect(ok.timeSec).toEqual({ min: 15 + 15 * 3, max: 180 + 180 * 3 });
  });

  it("says a plan-only route is plan-only even when its support has no reason", () => {
    const b = withBridge({ support: { supported: true, executable: false, reason: null }, feeBps: 0, timeSec: null, error: null });
    expect(b).toMatchObject({ feasible: true, executable: false });
    expect(b.blockers).toEqual([]);
  });

  it("prices the source leg of a Solana source without an approval", () => {
    const b = planRoutes(
      inputs({
        sourceChain: "solana",
        reps: [rep("solana", "tok-sol", { tradability: null }), rep("ethereum", "tok-eth")],
        costs: { solana: fees(0.01, 0), ethereum: fees(0.2, 0.2) },
        bridges: {
          "solana>ethereum": { support: { supported: true, executable: false, reason: "plan only" }, feeBps: 0, timeSec: { min: 17, max: 120 }, error: null },
        },
      }),
    ).options.find((o) => o.kind === "bridge_then_buy")!;
    expect(b.costs.find((c) => c.code === "bridge_source_fee")!.usd).toBeCloseTo(0.01, 4);
    expect(b.operations).toBe(1 + 1 + 2);
  });
});

describe("the recommendation at its edges", () => {
  it("notes a priced route that can't run without a comparison when there is no local route at all", () => {
    const p = planRoutes(
      inputs({
        settings: { ...DEFAULT_CROSS_CHAIN, enabled: false },
        reps: [rep("ethereum", "tok", { tradability: null }), rep("bsc", "tok-bsc")],
        bridges: { "ethereum>bsc": { support: EXEC, feeBps: 0, timeSec: { min: 900, max: 1500 }, error: null } },
      }),
    );
    expect(p.notes.join(" ")).toMatch(/priced but can't run now: Cross-chain execution is off/);
    expect(p.notes.join(" ")).not.toMatch(/would save/);
    expect(p.recommended?.kind).toBe("accumulate");
  });

  it("keeps a route whose cost is mostly price impact instead of waiting for more money", () => {
    const p = planRoutes(
      inputs({
        reps: [rep("ethereum", "tok", { tradability: assessment("ethereum", [size({ roundTripCostPct: 20 })]) })],
        costs: { ethereum: fees(0.05, 0.05) },
      }),
    );
    expect(p.options[0]!.totalCostPct!).toBeGreaterThan(3);
    expect(p.recommended?.kind).toBe("local_buy");
  });

  it("takes the free balance on the chain that holds the most of it", () => {
    const p = planRoutes(
      inputs({
        reps: [rep("ethereum", "tok"), rep("bsc", "tok-bsc")],
        holdings: [
          { chain: "bsc", address: "tok-bsc", symbol: null, freeUsd: 30, wallet: "small" },
          { chain: "bsc", address: "tok-bsc", symbol: "TOK", freeUsd: 400, wallet: "big" },
          { chain: "bsc", address: "tok-bsc", symbol: "TOK", freeUsd: 100, wallet: "middle" },
        ],
      }),
    );
    const held = p.options.filter((o) => o.kind === "existing_balance");
    expect(held).toHaveLength(1);
    expect(held[0]!.steps[0]).toMatch(/\$400\.00 of TOK is free in big/);
  });

  it("names an unnamed holding by its address", () => {
    const p = planRoutes(
      inputs({
        reps: [rep("ethereum", "tok"), rep("bsc", "tok-bsc")],
        holdings: [{ chain: "bsc", address: "tok-bsc", symbol: null, freeUsd: 400, wallet: "w" }],
      }),
    );
    expect(p.options.find((o) => o.kind === "existing_balance")!.label).toBe("Use the tok-bsc already free on BNB Smart Chain");
  });

  it("prefers an unknown cost last when choosing the cheapest", () => {
    const p = planRoutes(
      inputs({
        reps: [rep("ethereum", "a"), rep("ethereum", "b")],
        costs: { ethereum: fees(0.1, 0.1) },
      }),
    );
    expect(p.options.filter((o) => o.kind === "local_buy")).toHaveLength(2);
    expect(p.recommended?.kind).toBe("local_buy");
  });
});
