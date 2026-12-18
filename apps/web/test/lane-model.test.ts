/**
 * What the panel shows of a strategy with lanes: which addresses the deposit tab lists (lanes that share an address are one entry,
 * the others stay apart), what each chain needs fees for, and where owed money stands.
 */
import { describe, expect, it } from "vitest";
import type { Basket, StrategyLane } from "@diversify/shared";
import { depositGroups, groupLabel, owedStatus, tokensPerChain } from "../src/features/strategies/lane-model.ts";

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
