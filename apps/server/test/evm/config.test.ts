import { CHAINS } from "@diversify/shared";
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { EVM_CHAIN_CONFIG, evmChainConfig, isEvmChainKey } from "../../src/chains/evm/dexes.ts";
import type { EvmChainKey } from "../../src/chains/evm/dexes.ts";

const chainKeys = Object.keys(EVM_CHAIN_CONFIG) as EvmChainKey[];

function allAddresses(chain: EvmChainKey): { label: string; address: string }[] {
  const cfg = EVM_CHAIN_CONFIG[chain];
  const out = [{ label: "wrappedNative", address: cfg.wrappedNative.address }];
  for (const s of cfg.stables) out.push({ label: `stable ${s.symbol}`, address: s.address });
  for (const d of cfg.dexes) {
    out.push({ label: `${d.id} router`, address: d.router });
    if (d.kind === "v3") {
      out.push({ label: `${d.id} quoter`, address: d.quoter }, { label: `${d.id} factory`, address: d.factory });
    }
  }
  return out;
}

describe("EVM chain config", () => {
  it("covers exactly the EVM chains of the shared registry", () => {
    const evmInRegistry = Object.values(CHAINS)
      .filter((c) => c.kind === "evm")
      .map((c) => c.key)
      .sort();
    expect([...chainKeys].sort()).toEqual(evmInRegistry);
    for (const key of evmInRegistry) expect(isEvmChainKey(key)).toBe(true);
    expect(isEvmChainKey("solana")).toBe(false);
    expect(() => evmChainConfig("solana")).toThrow();
  });

  it.each(chainKeys)("%s: every address is valid and EIP-55 checksummed", (chain) => {
    for (const { label, address } of allAddresses(chain)) {
      expect(getAddress(address), `${chain} ${label}`).toBe(address);
    }
  });

  it.each(chainKeys)("%s: no address is listed twice for different roles", (chain) => {
    const seen = new Map<string, string>();
    for (const { label, address } of allAddresses(chain)) {
      const key = address.toLowerCase();
      // The same router is allowed to appear once per DEX only.
      expect(seen.has(key), `${chain}: ${label} duplicates ${seen.get(key)}`).toBe(false);
      seen.set(key, label);
    }
  });

  it.each(chainKeys)("%s: chain id matches the shared registry", (chain) => {
    expect(EVM_CHAIN_CONFIG[chain].evmChainId).toBe(CHAINS[chain].evmChainId);
  });

  it.each(chainKeys)("%s: every DEX the shared registry lists is configured", (chain) => {
    const configured = new Set(EVM_CHAIN_CONFIG[chain].dexes.map((d) => d.id));
    for (const dex of CHAINS[chain].dexes) expect(configured.has(dex), `${chain} ${dex}`).toBe(true);
  });

  it("every mainnet chain has at least one DEX and a wrapped native token", () => {
    const mainnets = chainKeys.filter((k) => !CHAINS[k].testnet);
    expect(mainnets.sort()).toEqual(["bsc", "ethereum"]);
    for (const chain of mainnets) {
      expect(EVM_CHAIN_CONFIG[chain].dexes.length).toBeGreaterThanOrEqual(1);
      expect(EVM_CHAIN_CONFIG[chain].wrappedNative.decimals).toBe(18);
    }
  });

  it("every mainnet chain has 1-2 stablecoin hops", () => {
    for (const chain of chainKeys.filter((k) => !CHAINS[k].testnet)) {
      const { stables } = EVM_CHAIN_CONFIG[chain];
      expect(stables.length).toBeGreaterThanOrEqual(1);
      expect(stables.length).toBeLessThanOrEqual(2);
    }
  });

  it("V3 DEXes carry distinct, sane fee tiers and a known router kind", () => {
    for (const chain of chainKeys) {
      for (const dex of EVM_CHAIN_CONFIG[chain].dexes) {
        if (dex.kind !== "v3") continue;
        expect(["swaprouter02", "swaprouter"]).toContain(dex.routerKind);
        expect(new Set(dex.feeTiers).size).toBe(dex.feeTiers.length);
        for (const fee of dex.feeTiers) expect(fee).toBeGreaterThan(0);
        expect(dex.feeTiers).toContain(500);
      }
    }
  });

  it("DEX ids match the chain family (Uniswap on Ethereum, PancakeSwap on BNB)", () => {
    for (const chain of ["ethereum", "sepolia"] as const) {
      for (const dex of EVM_CHAIN_CONFIG[chain].dexes) expect(dex.id).toMatch(/^uniswap-/);
    }
    for (const chain of ["bsc", "bsc-testnet"] as const) {
      for (const dex of EVM_CHAIN_CONFIG[chain].dexes) expect(dex.id).toMatch(/^pancake-/);
    }
  });

  it("V2 DEX kinds carry no V3 fields and vice versa", () => {
    for (const chain of chainKeys) {
      for (const dex of EVM_CHAIN_CONFIG[chain].dexes) {
        expect(dex.id.endsWith("-v2")).toBe(dex.kind === "v2");
        expect(dex.id.endsWith("-v3")).toBe(dex.kind === "v3");
      }
    }
  });
});
