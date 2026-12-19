import { DEFAULT_CROSS_CHAIN, type ChainKey, type CrossChainSettings, type Tradability } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { planRoutes, type BridgeInfo, type ChainCosts, type PlanInputs, type PlanRep } from "../../src/engine/crosschain.ts";

const NOW = "2026-12-14T12:00:00.000Z";
const EXEC_PAIR: BridgeInfo["support"] = { supported: true, executable: true, reason: null };
const PLAN_ONLY: BridgeInfo["support"] = {
  supported: true,
  executable: false,
  reason: "Not executable yet: the Solana destination leg of CCTP is plan-only here",
};

/** Round-trip cost and impact for a token at $100: what get_tradability would have stored. */
function assessed(
  chain: ChainKey,
  token: string,
  roundTripPct: number,
  status: "TRADABLE" | "TRADABLE_WITH_LIMITS" | "NO_BUY_ROUTE" = "TRADABLE",
): Tradability {
  return {
    chain,
    token,
    symbol: null,
    quoteAsset: "usdc",
    checkedAt: NOW,
    status,
    maxTradableUsd: status === "NO_BUY_ROUTE" ? null : 100,
    sizes: [
      {
        usd: 100,
        amountIn: "100000000",
        status,
        reason: status === "NO_BUY_ROUTE" ? "no route" : null,
        buy: { source: "jupiter-metis", router: "x", executable: true, amountOut: "1", priceImpactBps: Math.round(roundTripPct * 50), error: null },
        sell: null,
        alternatives: [],
        roundTripCostPct: roundTripPct,
        referenceDeviationPct: null,
      },
    ],
  };
}

const rep = (chain: ChainKey, address: string, over: Partial<PlanRep> = {}): PlanRep => ({
  chain,
  address,
  symbol: address.toUpperCase(),
  provider: "xstocks",
  halted: false,
  tradability: assessed(chain, address, 2),
  requested: true,
  ...over,
});

const fees = (swap: number, approval = 0): ChainCosts => ({ enabled: true, swapFeeUsd: swap, approvalFeeUsd: approval });

function inputs(over: Partial<PlanInputs> = {}): PlanInputs {
  return {
    now: NOW,
    sourceChain: "ethereum",
    amountUsd: 100,
    speed: "standard",
    settings: { ...DEFAULT_CROSS_CHAIN, enabled: true },
    underlying: "NVDA",
    reps: [
      rep("ethereum", "nvdax-eth", { tradability: assessed("ethereum", "nvdax-eth", 6) }),
      rep("bsc", "nvdax-bsc", { tradability: assessed("bsc", "nvdax-bsc", 1) }),
    ],
    freeStableUsd: null,
    holdings: [],
    costs: { ethereum: fees(0.3, 0.2), bsc: fees(0.02, 0.01) },
    bridges: { "ethereum>bsc": { support: EXEC_PAIR, feeBps: 0, timeSec: { min: 900, max: 1500 }, error: null } },
    notes: [],
    ...over,
  };
}

const kinds = (p: ReturnType<typeof planRoutes>) => p.options.map((o) => o.kind);
const option = (p: ReturnType<typeof planRoutes>, kind: string) => p.options.find((o) => o.kind === kind)!;

describe("route planner: local first", () => {
  it("keeps the local buy when the cross-chain saving is below the minimum gain", () => {
    // local 3% + $0.50; bridge 0.5% + gas; the saving is under 1% of the amount only once the bridge's own fees count
    const p = planRoutes(
      inputs({
        reps: [
          rep("ethereum", "nvdax-eth", { tradability: assessed("ethereum", "nvdax-eth", 2) }),
          rep("bsc", "nvdax-bsc", { tradability: assessed("bsc", "nvdax-bsc", 1.4) }),
        ],
        settings: { ...DEFAULT_CROSS_CHAIN, enabled: true, minGainPct: 1 },
      }),
    );
    expect(p.recommended?.kind).toBe("local_buy");
    expect(p.notes.join(" ")).toMatch(/minimum gain/);
  });

  it("prefers the bridge only when it saves at least minGainPct of the amount", () => {
    const p = planRoutes(inputs()); // local ~3.5% (3% impact + fees), bridge ~0.9% (0.5% impact + fees)
    const local = option(p, "local_buy");
    const bridge = option(p, "bridge_then_buy");
    expect(local.totalCostPct).toBeGreaterThan(bridge.totalCostPct!);
    expect(p.recommended).toMatchObject({ kind: "bridge_then_buy" });
    expect(p.recommended?.reason).toMatch(/saves .*% of the amount against the best local route/);
  });

  it("raises the bar with the setting: the same saving no longer wins at 5%", () => {
    const p = planRoutes(inputs({ settings: { ...DEFAULT_CROSS_CHAIN, enabled: true, minGainPct: 5 } }));
    expect(p.recommended?.kind).toBe("local_buy");
  });

  it("counts every cost of the bridge: protocol fee, both chains' gas, the destination buy", () => {
    const p = planRoutes(
      inputs({ speed: "fast", bridges: { "ethereum>bsc": { support: EXEC_PAIR, feeBps: 1, timeSec: { min: 20, max: 120 }, error: null } } }),
    );
    const bridge = option(p, "bridge_then_buy");
    const by = Object.fromEntries(bridge.costs.map((c) => [c.code, c.usd]));
    expect(by.bridge_protocol_fee).toBeCloseTo(0.01, 4); // 1 bp of $100
    expect(by.bridge_source_fee).toBeCloseTo(0.5, 4); // approval + burn on Ethereum
    expect(by.bridge_destination_fee).toBeCloseTo(0.02, 4);
    expect(by.price_impact).toBeCloseTo(0.5, 2); // half of a 1% round trip, of the amount net of the fee
    expect(bridge.totalCostUsd).toBeCloseTo(0.01 + 0.5 + 0.02 + 0.5 + 0.02 + 0.01, 1);
    expect(bridge.operations).toBe(2 + 1 + 2);
    expect(bridge.timeSec!.min).toBeLessThan(300); // fast transfer
  });
});

describe("route planner: when the bridge cannot run", () => {
  it("prices it but never recommends it while cross-chain execution is off ", () => {
    const p = planRoutes(inputs({ settings: { ...DEFAULT_CROSS_CHAIN, enabled: false } }));
    const bridge = option(p, "bridge_then_buy");
    expect(bridge).toMatchObject({ feasible: true, executable: false });
    expect(bridge.blockers.join(" ")).toMatch(/Cross-chain execution is off/);
    expect(p.recommended?.kind).toBe("local_buy");
    expect(p.notes.join(" ")).toMatch(/priced but can't run now/);
  });

  it("marks a Solana leg plan-only with its reason, and recommends the local route", () => {
    const p = planRoutes(
      inputs({
        sourceChain: "ethereum",
        reps: [
          rep("ethereum", "nvdax-eth", { tradability: assessed("ethereum", "nvdax-eth", 6) }),
          rep("solana", "nvdax-sol", { tradability: assessed("solana", "nvdax-sol", 1) }),
        ],
        costs: { ethereum: fees(0.3, 0.2), solana: fees(0.01) },
        bridges: { "ethereum>solana": { support: PLAN_ONLY, feeBps: 0, timeSec: { min: 900, max: 1500 }, error: null } },
      }),
    );
    const bridge = option(p, "bridge_then_buy");
    expect(bridge).toMatchObject({ feasible: true, executable: false });
    expect(bridge.blockers.join(" ")).toMatch(/Not executable yet/);
    expect(p.recommended?.kind).toBe("local_buy");
  });

  it("refuses BNB Smart Chain as a bridge endpoint", () => {
    const p = planRoutes(
      inputs({
        sourceChain: "bsc",
        reps: [
          rep("bsc", "nvdax-bsc", { tradability: assessed("bsc", "nvdax-bsc", 6) }),
          rep("ethereum", "nvdax-eth", { tradability: assessed("ethereum", "nvdax-eth", 1) }),
        ],
        bridges: {
          "bsc>ethereum": {
            support: { supported: false, executable: false, reason: "BNB Smart Chain is not a USDC CCTP chain" },
            feeBps: null,
            timeSec: null,
            error: null,
          },
        },
      }),
    );
    expect(option(p, "bridge_then_buy")).toMatchObject({ feasible: false, executable: false });
    expect(option(p, "bridge_then_buy").blockers[0]).toMatch(/not a USDC CCTP chain/);
  });

  it("refuses a bridge whose fee is above the owner's limit", () => {
    const p = planRoutes(
      inputs({
        settings: { ...DEFAULT_CROSS_CHAIN, enabled: true, maxBridgeFeePct: 0.005 },
        bridges: { "ethereum>bsc": { support: EXEC_PAIR, feeBps: 1, timeSec: null, error: null } },
      }),
    );
    expect(option(p, "bridge_then_buy").feasible).toBe(false);
    expect(option(p, "bridge_then_buy").blockers.join(" ")).toMatch(/above your limit/);
    expect(p.recommended?.kind).toBe("local_buy");
  });

  it("says what is missing instead of guessing: an unassessed token needs get_tradability", () => {
    const p = planRoutes(inputs({ reps: [rep("ethereum", "nvdax-eth", { tradability: null }), rep("bsc", "nvdax-bsc")] }));
    const local = option(p, "local_buy");
    expect(local.feasible).toBe(false);
    expect(local.needs).toEqual(["get_tradability ethereum nvdax-eth"]);
    // With no local route, the bridge is the answer.
    expect(p.recommended?.kind).toBe("bridge_then_buy");
    expect(p.recommended?.reason).toMatch(/No local route works/);
  });

  it("falls back to accumulating when nothing can run", () => {
    const p = planRoutes(
      inputs({ settings: { ...DEFAULT_CROSS_CHAIN, enabled: false }, reps: [rep("ethereum", "nvdax-eth", { halted: true }), rep("bsc", "nvdax-bsc")] }),
    );
    expect(p.recommended?.kind).toBe("accumulate");
    expect(p.recommended?.reason).toMatch(/No route is feasible/);
  });
});

describe("route planner: the other routes", () => {
  it("never substitutes another issuer's token for the one asked for, unless the asked one can't be bought", () => {
    const base = inputs({
      reps: [
        rep("ethereum", "asked", { tradability: assessed("ethereum", "asked", 8) }),
        rep("ethereum", "other", { provider: "ondo", requested: false, tradability: assessed("ethereum", "other", 0.5) }),
      ],
      bridges: {},
    });
    const cheap = planRoutes(base);
    expect(option(cheap, "alternative_representation").totalCostPct!).toBeLessThan(option(cheap, "local_buy").totalCostPct!);
    expect(cheap.recommended?.kind).toBe("local_buy");
    expect(option(cheap, "alternative_representation").risks.join(" ")).toMatch(/different instrument/);

    const blocked = planRoutes({ ...base, reps: [rep("ethereum", "asked", { tradability: assessed("ethereum", "asked", 8, "NO_BUY_ROUTE") }), base.reps[1]!] });
    expect(blocked.recommended?.kind).toBe("alternative_representation");
  });

  it("offers what is already held free on another chain, at no cost, and only when it covers the amount", () => {
    const p = planRoutes(inputs({ holdings: [{ chain: "bsc", address: "nvdax-bsc", symbol: "NVDAX", freeUsd: 250, wallet: "BSC main" }] }));
    const held = option(p, "existing_balance");
    expect(held).toMatchObject({ feasible: true, totalCostUsd: 0, operations: 0 });
    expect(held.risks.join(" ")).toMatch(/never wrapped or bridged/);
    expect(p.recommended?.kind).toBe("existing_balance"); // it saves the whole cost of the local buy
    const partial = planRoutes(inputs({ holdings: [{ chain: "bsc", address: "nvdax-bsc", symbol: "NVDAX", freeUsd: 40, wallet: "BSC main" }] }));
    expect(option(partial, "existing_balance")).toMatchObject({ feasible: false });
    expect(option(partial, "existing_balance").blockers[0]).toMatch(/Only \$40\.00 of \$100\.00 is free/);
  });

  it("recommends accumulating when even the cheapest route is mostly fixed network fees on a small amount", () => {
    const p = planRoutes(
      inputs({
        amountUsd: 10,
        reps: [rep("ethereum", "nvdax-eth", { tradability: assessed("ethereum", "nvdax-eth", 0.2) })],
        bridges: {},
        costs: { ethereum: fees(1.5, 0.8) }, // $2.30 of fees on $10
      }),
    );
    expect(option(p, "local_buy").totalCostPct).toBeGreaterThan(20);
    expect(p.recommended?.kind).toBe("accumulate");
    expect(p.recommended?.reason).toMatch(/mostly fixed network fees/);
  });

  it("does not count money the wallet doesn't have free", () => {
    const p = planRoutes(inputs({ freeStableUsd: 30 }));
    expect(option(p, "local_buy")).toMatchObject({ feasible: false });
    expect(option(p, "local_buy").blockers.join(" ")).toMatch(/only \$30\.00 of free stablecoin/);
    expect(option(p, "bridge_then_buy").feasible).toBe(false);
  });

  it("always lists the same options in a stable order, ending with accumulate", () => {
    const p = planRoutes(inputs());
    expect(kinds(p)).toEqual(["local_buy", "bridge_then_buy", "accumulate"]);
    expect(p.notes[p.notes.length - 1]).toMatch(/Preview only/);
  });
});

describe("settings the planner reads", () => {
  it("is on by default (ADR 0005) with sane bounds", () => {
    const s: CrossChainSettings = DEFAULT_CROSS_CHAIN;
    expect(s).toEqual({ enabled: true, maxBridgeFeePct: 0.5, minGainPct: 1, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
  });
});
