import { createPublicClient, defineChain, fallback, http } from "viem";
import type { Chain } from "viem";
import type { EvmChainKey } from "./dexes.ts";

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

/**
 * Own minimal chain definitions instead of `import { mainnet, ... } from "viem/chains"`: that barrel loads ~800 chain
 * files and cost ~0.4 s of every start-up. What viem needs from them is the id, the native coin, the block time (client
 * cache and polling defaults) and the Multicall3 address behind client.multicall; test/evm/viem-chains.test.ts checks
 * these against viem's own definitions.
 */
export const VIEM_CHAINS: Record<EvmChainKey, Chain> = {
  ethereum: defineChain({
    id: 1,
    name: "Ethereum",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    blockTime: 12_000,
    rpcUrls: { default: { http: ["https://ethereum-rpc.publicnode.com"] } },
    contracts: { multicall3: { address: MULTICALL3, blockCreated: 14_353_601 } },
  }),
  bsc: defineChain({
    id: 56,
    name: "BNB Smart Chain",
    nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
    blockTime: 750,
    rpcUrls: { default: { http: ["https://bsc-rpc.publicnode.com"] } },
    contracts: { multicall3: { address: MULTICALL3, blockCreated: 15_921_452 } },
  }),
  sepolia: defineChain({
    id: 11_155_111,
    name: "Sepolia",
    nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["https://ethereum-sepolia-rpc.publicnode.com"] } },
    contracts: { multicall3: { address: MULTICALL3, blockCreated: 751_532 } },
    testnet: true,
  }),
  "bsc-testnet": defineChain({
    id: 97,
    name: "BNB Smart Chain Testnet",
    nativeCurrency: { name: "BNB", symbol: "tBNB", decimals: 18 },
    rpcUrls: { default: { http: ["https://bsc-testnet-rpc.publicnode.com"] } },
    contracts: { multicall3: { address: MULTICALL3, blockCreated: 17_422_483 } },
    testnet: true,
  }),
};

/** Public client over a fallback transport: RPCs are tried in order and rotated on failure. */
export function createEvmClient(chain: EvmChainKey, rpcUrls: readonly string[]) {
  if (rpcUrls.length === 0) throw new Error(`EvmDriver(${chain}): at least one RPC URL is required`);
  return createPublicClient({
    chain: VIEM_CHAINS[chain],
    transport: fallback(
      rpcUrls.map((url) => http(url)),
      { retryCount: 1 },
    ),
  });
}

export type EvmClient = ReturnType<typeof createEvmClient>;
