import { CHAIN_STABLES, CHAINS, type ChainKey, envSuffix, MAINNET_CHAINS } from "@diversify/shared";
import { describe, expect, it } from "vitest";

describe("chain facts as data", () => {
  it("names the chains real money is on, in CHAINS order", () => {
    expect(MAINNET_CHAINS).toEqual(["ethereum", "bsc", "solana"]);
  });

  it("turns a chain key into the suffix of its environment variables", () => {
    expect((Object.keys(CHAINS) as ChainKey[]).map(envSuffix)).toEqual(["ETHEREUM", "BSC", "SOLANA", "SEPOLIA", "BSC_TESTNET", "SOLANA_DEVNET", "MOCK"]);
  });

  it("gives every pinned stablecoin its decimals", () => {
    const decimals = Object.fromEntries(Object.entries(CHAIN_STABLES).map(([chain, stables]) => [chain, stables.map((s) => s.decimals)]));
    expect(decimals).toEqual({ ethereum: [6, 6], bsc: [18, 18], solana: [6, 6], sepolia: [6], "bsc-testnet": [], "solana-devnet": [], mock: [6] });
  });
});
