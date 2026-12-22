/**
 * What the panel shows of a strategy with lanes: which addresses the deposit tab lists (lanes that share an address are one entry,
 * the others stay apart), what each chain needs fees for, and where owed money stands.
 */
import { describe, expect, it } from "vitest";
import type { Basket, Strategy, StrategyLane } from "@diversify/shared";
import type { BatchPreview } from "../src/lib/types.ts";
import {
  deliveryFamilies,
  deliveryTargets,
  depositGroups,
  familyLabel,
  groupLabel,
  owedStatus,
  previewSections,
  tokensPerChain,
} from "../src/features/strategies/lane-model.ts";

const EVM = "0x6F2c8A41d09B7e35C1a8E4b7D3f9026A5c1B8e47";
const EVM_2 = "0x1111111111111111111111111111111111111111";
const SOL = "Hq3Tn7WvXk2RbYd9LpFz5sMcAe8UjGo4NiVt6KxBrZwD";
const lane = (chain: StrategyLane["chain"], address: string): StrategyLane => ({ chain, walletId: `w_${chain}`, address });

describe("deposit addresses", () => {
  it("lanes that share an address are one entry, labelled with every chain", () => {
    const groups = depositGroups([lane("ethereum", EVM), lane("solana", SOL), lane("bsc", EVM.toLowerCase())]);
    expect(groups.map((g) => g.address)).toEqual([EVM, SOL]);
    expect(groups.map(groupLabel)).toEqual(["Ethereum · BNB Smart Chain", "Solana"]);
  });

  it("different addresses stay apart, even on the same kind of chain", () => {
    const groups = depositGroups([lane("ethereum", EVM), lane("bsc", EVM_2), lane("solana", SOL)]);
    expect(groups.map(groupLabel)).toEqual(["Ethereum", "BNB Smart Chain", "Solana"]);
  });

  it("a single-chain strategy has no lanes and so no entries", () => {
    expect(depositGroups([])).toEqual([]);
  });
});

describe("tokens per chain", () => {
  const basket = (chain: Basket["chain"], items: Basket["items"]): Basket => ({
    id: "b",
    name: "B",
    chain,
    sector: "",
    description: "",
    items,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  });

  it("counts each token on the chain it is bought on, the stablecoin share on none", () => {
    const counts = tokensPerChain([
      basket("ethereum", [
        { token: "0xaaa", weightBps: 4000 },
        { token: "SoLmInT", weightBps: 3000, chain: "solana" },
        { token: "0xbbb", weightBps: 2000, chain: "bsc" },
        { token: "cash", weightBps: 1000 },
      ]),
    ]);
    expect(Object.fromEntries(counts)).toEqual({ ethereum: 1, solana: 1, bsc: 1 });
  });

  it("counts a token of two baskets once", () => {
    const one = basket("ethereum", [{ token: "0xAAA", weightBps: 10_000 }]);
    const two = basket("ethereum", [{ token: "0xaaa", weightBps: 10_000 }]);
    expect(tokensPerChain([one, two]).get("ethereum")).toBe(1);
  });
});

describe("what owed money waits for", () => {
  it("never moves when no route fits the limit, waits below its minimum, is ready at or above it", () => {
    expect(owedStatus({ usd: 4, minTransferUsd: null })).toBe("never");
    expect(owedStatus({ usd: 40, minTransferUsd: 50 })).toBe("waits");
    expect(owedStatus({ usd: 50, minTransferUsd: 50 })).toBe("ready");
    expect(owedStatus({ usd: 60, minTransferUsd: 50 })).toBe("ready");
  });
});

describe("delivery per chain family", () => {
  const basket = (chain: Basket["chain"], items: Basket["items"]): Basket => ({
    id: "b",
    name: "B",
    chain,
    sector: "",
    description: "",
    items,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  });
  const across = basket("ethereum", [
    { token: "0xaaa", weightBps: 4000 },
    { token: "SoLmInT", weightBps: 3000, chain: "solana" },
    { token: "0xbbb", weightBps: 2000, chain: "bsc" },
    { token: "cash", weightBps: 1000 },
  ]);

  it("a basket across Ethereum, Solana and BNB Smart Chain needs two addresses: the EVM one covers two chains", () => {
    const families = deliveryFamilies("ethereum", [across]);
    expect(families.map((f) => [f.family, f.own, f.chains])).toEqual([
      ["evm", true, ["ethereum", "bsc"]],
      ["solana", false, ["solana"]],
    ]);
    expect(families.map(familyLabel)).toEqual(["Ethereum · BNB Smart Chain", "Solana"]);
  });

  it("the strategy's own family comes first, whichever chain the basket lists first", () => {
    const families = deliveryFamilies("solana", [across]);
    expect(families.map((f) => [f.family, f.own])).toEqual([
      ["solana", true],
      ["evm", false],
    ]);
  });

  it("a basket on one chain, none picked yet or no wallet yet has at most one family", () => {
    expect(deliveryFamilies("ethereum", [basket("ethereum", [{ token: "0xaaa", weightBps: 10_000 }])]).map((f) => f.family)).toEqual(["evm"]);
    expect(deliveryFamilies("ethereum", [])).toHaveLength(1);
    expect(deliveryFamilies(undefined, [across])).toEqual([]);
  });

  it("an address asked for or kept ahead gets a place of its own, last, unless the baskets buy on its family already", () => {
    const eth = basket("ethereum", [{ token: "0xaaa", weightBps: 10_000 }]);
    expect(deliveryFamilies("ethereum", [eth], ["solana"])).toEqual([
      { family: "evm", chains: ["ethereum"], own: true },
      { family: "solana", chains: ["solana"], own: false, later: true },
    ]);
    expect(deliveryFamilies("ethereum", [across], ["solana"])).toEqual(deliveryFamilies("ethereum", [across]));
    expect(deliveryFamilies("solana", [], ["ethereum", "bsc"])[1]).toEqual({ family: "evm", chains: ["ethereum", "bsc"], own: false, later: true });
  });

  it("the baskets of a rotation add up, each chain once", () => {
    const sol = basket("solana", [{ token: "SoLmInT", weightBps: 10_000 }]);
    expect(deliveryFamilies("ethereum", [across, sol]).map((f) => f.family)).toEqual(["evm", "solana"]);
  });

  const strategy = (destination: Strategy["destination"], lanes: StrategyLane[]): Pick<Strategy, "chain" | "lanes" | "destination"> => ({
    chain: "ethereum",
    lanes,
    destination,
  });
  const lanes = [lane("ethereum", EVM), lane("solana", SOL), lane("bsc", EVM)];

  it("lists the addresses a strategy forwards to, its own family first, with the chains each serves", () => {
    const targets = deliveryTargets(strategy({ mode: "forward", address: EVM_2, delivery: "forward", family: { solana: SOL } }, lanes));
    expect(targets).toEqual([
      { address: EVM_2, label: "Ethereum · BNB Smart Chain" },
      { address: SOL, label: "Solana" },
    ]);
  });

  it("a strategy on one chain has one address with no chain names, and holding has none", () => {
    expect(deliveryTargets(strategy({ mode: "forward", address: EVM_2, delivery: "forward" }, []))).toEqual([{ address: EVM_2, label: "" }]);
    expect(deliveryTargets(strategy({ mode: "hold" }, lanes))).toEqual([]);
  });
});

describe("the preview by chain", () => {
  const plan = {
    totalUsd: 10,
    feeEstimateUsd: 0.3,
    legs: [],
    status: "waiting" as const,
    waitingReason: "Accumulating",
    blockingReasons: ["BELOW_MINIMUM"],
    nextCheckAt: null,
  };
  const owed = { from: { chain: "ethereum" as const, coin: "USDC" as const }, toChain: "bsc" as const, usd: 4, minTransferUsd: 5.79, reason: "waits" };

  const home = { chain: "ethereum" as const, state: { lanes: [] } };
  const owedToHome = { from: { chain: "solana" as const, coin: "USDT" as const }, toChain: "ethereum" as const, usd: 7, minTransferUsd: 6, reason: "ready" };

  it("is one plan, no sections, for a strategy on one chain", () => {
    expect(previewSections(home, { basketId: "b", ...plan })).toEqual([]);
  });

  it("puts the strategy's own chain first, then the other lanes in the server's order with what is owed to each", () => {
    const preview: BatchPreview = {
      basketId: "b",
      ...plan,
      lanes: [
        { chain: "solana", walletId: "w_sol", ...plan, owed: [] },
        { chain: "bsc", walletId: "w_bsc", ...plan, status: "empty", owed: [owed] },
      ],
    };
    const sections = previewSections(home, preview);
    expect(sections.map((s) => s.chain)).toEqual(["ethereum", "solana", "bsc"]);
    expect(sections.map((s) => s.owed.length)).toEqual([0, 0, 1]);
    // The top level is the first section's plan; a lane's own fields are its plan, what is owed to it kept apart.
    expect(sections[0]?.plan.totalUsd).toBe(10);
    expect(sections[2]?.plan.status).toBe("empty");
    expect(Object.keys(sections[2]?.plan ?? {})).not.toContain("owed");
  });

  it("takes what is owed to the strategy's own chain from its state: the preview's top level does not carry it", () => {
    const preview: BatchPreview = { basketId: "b", ...plan, lanes: [{ chain: "solana", walletId: "w_sol", ...plan, owed: [] }] };
    const sections = previewSections(
      { chain: "ethereum", state: { lanes: [{ chain: "ethereum", potUsd: 3, cashUsd: 0, inTransitUsd: 0, owed: [owedToHome] }] } },
      preview,
    );
    expect(sections[0]?.owed).toEqual([owedToHome]);
    expect(sections[1]?.owed).toEqual([]);
  });
});
