import { BaseError, createPublicClient, defineChain, fallback, http, TimeoutError } from "viem";
import type { Chain, Transport } from "viem";
import type { EvmChainKey } from "./dexes.ts";

export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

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

/** How long a node may take while another one can be asked instead; viem's own 10 s otherwise. */
const QUICK_MS = 2_000;
/** A node that took longer is asked after the others for this long. */
const SLOW_MEMORY_MS = 60_000;

const cutShort = (err: unknown) => err instanceof BaseError && err.walk((e) => e instanceof TimeoutError) !== null;

/**
 * The nodes in order, the next one when one fails. A node that hangs costs a request QUICK_MS, and only the first request: each step of a
 * buy is several requests, and each waited 10 s for it (2026-12-23: 21 s to confirm an approval on BNB Smart Chain). One that was cut
 * short is asked again with the whole time after the others, so a slow node that is the only one left still answers.
 */
function nodesInTurn(rpcUrls: readonly string[]): Transport {
  const slowUntil = new Map<string, number>();
  /** `failed`: why each node did not answer this request. */
  const quick =
    (url: string, failed: Map<string, unknown>): Transport =>
    (config) => {
      const node = http(url, { timeout: QUICK_MS })(config);
      const request: typeof node.request = async (...args) => {
        try {
          return await node.request(...args);
        } catch (err) {
          failed.set(url, err);
          if (cutShort(err)) slowUntil.set(url, Date.now() + SLOW_MEMORY_MS);
          throw err;
        }
      };
      return { ...node, request };
    };
  const again =
    (url: string, failed: Map<string, unknown>): Transport =>
    (config) => {
      const node = http(url)(config);
      const request: typeof node.request = async (...args) => {
        if (!cutShort(failed.get(url))) throw failed.get(url);
        return node.request(...args);
      };
      return { ...node, request };
    };
  return (config) => {
    const request: ReturnType<Transport>["request"] = (...args) => {
      const slow = (url: string) => (slowUntil.get(url) ?? 0) > Date.now();
      const order = [...rpcUrls.filter((u) => !slow(u)), ...rpcUrls.filter(slow)];
      const first = order.slice(0, -1);
      const failed = new Map<string, unknown>();
      const turns = [...first.map((u) => quick(u, failed)), ...order.slice(-1).map((u) => http(u)), ...first.map((u) => again(u, failed))];
      return fallback(turns, { retryCount: 1 })(config).request(...args);
    };
    return { ...fallback(rpcUrls.map((url) => http(url)))(config), request };
  };
}

/** Public client over several RPCs: see nodesInTurn. */
export function createEvmClient(chain: EvmChainKey, rpcUrls: readonly string[]) {
  if (rpcUrls.length === 0) throw new Error(`EvmDriver(${chain}): at least one RPC URL is required`);
  return createPublicClient({
    chain: VIEM_CHAINS[chain],
    transport: nodesInTurn(rpcUrls),
  });
}

export type EvmClient = ReturnType<typeof createEvmClient>;
