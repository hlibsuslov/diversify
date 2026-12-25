import { CHAIN_STABLES, CHAINS, type ChainKey, envSuffix, MAINNET_CHAINS, stableOf } from "@diversify/shared";
import { describe, expect, it } from "vitest";

describe("chain facts as data", () => {
  it("names the chains real money is on, in CHAINS order", () => {
    expect(MAINNET_CHAINS).toEqual(["ethereum", "bsc", "solana"]);
  });

  it("turns a chain key into the suffix of its environment variables", () => {
    expect((Object.keys(CHAINS) as ChainKey[]).map(envSuffix)).toEqual(["ETHEREUM", "BSC", "SOLANA", "SEPOLIA", "BSC_TESTNET", "SOLANA_DEVNET", "MOCK"]);
  });

  it("finds a pinned stablecoin whatever the case of an EVM address", () => {
    expect(stableOf("ethereum", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")).toEqual({
      address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      symbol: "USDC",
      decimals: 6,
    });
    expect(stableOf("bsc", "0x55d398326f99059fF775485246999027B3197955")?.decimals).toBe(18);
  });

  it("finds a Solana mint only as it is written", () => {
    expect(stableOf("solana", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB")).toEqual({
      address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
      symbol: "USDT",
      decimals: 6,
    });
    expect(stableOf("solana", "es9vmfrzacermjfrf4h2fyd4kconky11mcce8benwnyb")).toBeNull();
  });

  it("knows no token that is not pinned", () => {
    expect(stableOf("ethereum", "0x6b175474e89094c44da98b954eedeac495271d0f")).toBeNull();
    expect(stableOf("bsc-testnet", "0xae13d989dac2f0debff460ac112a837c89baa7cd")).toBeNull();
    expect(stableOf("ethereum", "native")).toBeNull();
  });

  it("gives every pinned stablecoin its decimals", () => {
    const decimals = Object.fromEntries(Object.entries(CHAIN_STABLES).map(([chain, stables]) => [chain, stables.map((s) => s.decimals)]));
    expect(decimals).toEqual({ ethereum: [6, 6], bsc: [18, 18], solana: [6, 6], sepolia: [6], "bsc-testnet": [], "solana-devnet": [], mock: [6] });
  });
});
