import { CHAIN_STABLES, CHAINS, type ChainKey, MAINNET_CHAINS, WRAPPED_NATIVE as BASKET_WRAPPED } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { STABLECOINS, WRAPPED_NATIVE } from "../../src/chains/coins.ts";
import { VIEM_CHAINS } from "../../src/chains/evm/client.ts";
import { EVM_CHAIN_CONFIG, isEvmChainKey } from "../../src/chains/evm/dexes.ts";
import { RELAY_CHAINS, type RelayChain, relayStable } from "../../src/chains/relay/contracts.ts";
import { loadConfig } from "../../src/config.ts";

/**
 * What a chain needs beyond its row in CHAINS before real money can be on it. A new mainnet fails here, once per table it is
 * missing from (docs/design/new-chains.md, section 2).
 */
describe.each(MAINNET_CHAINS.map((chain) => [chain]))("a chain real money is on: %s", (chain: ChainKey) => {
  const stables = CHAIN_STABLES[chain];

  it("has stablecoins a strategy pays with, priced at a dollar", () => {
    expect(stables.length).toBeGreaterThan(0);
    for (const s of stables) expect(STABLECOINS[chain], s.symbol).toContain(s.address);
  });

  it("gives its stablecoins the decimals the Relay guard pins", () => {
    if (!(RELAY_CHAINS as readonly ChainKey[]).includes(chain)) return;
    for (const s of stables) expect(relayStable(chain as RelayChain, s.address)?.decimals, s.symbol).toBe(s.decimals);
  });

  it("has a default node, a name at DEX Screener and a wrapped coin", () => {
    expect(loadConfig({}).rpc[chain].length).toBeGreaterThan(0);
    expect(CHAINS[chain].slugs?.dexscreener).toBeTruthy();
    expect(WRAPPED_NATIVE[chain]).toBeTruthy();
  });

  it("has its EVM rows, and they agree with the shared ones", () => {
    if (CHAINS[chain].kind !== "evm") return;
    expect(isEvmChainKey(chain)).toBe(true);
    if (!isEvmChainKey(chain)) return;
    const cfg = EVM_CHAIN_CONFIG[chain];
    expect(VIEM_CHAINS[chain].id).toBe(CHAINS[chain].evmChainId);
    expect(cfg.evmChainId).toBe(CHAINS[chain].evmChainId);
    expect(BASKET_WRAPPED[chain]?.address).toBe(cfg.wrappedNative.address.toLowerCase());
    for (const ref of cfg.stables) {
      const pinned = stables.find((s) => s.address === ref.address.toLowerCase());
      if (pinned) expect(pinned.decimals, ref.symbol).toBe(ref.decimals);
    }
  });
});
