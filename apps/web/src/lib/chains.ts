import { CHAINS, type ChainKey, type DexId } from "@diversify/shared";
import { tNow } from "@/lib/i18n";

export const CHAIN_KEYS = Object.keys(CHAINS) as ChainKey[];
export const MAINNET_KEYS = CHAIN_KEYS.filter((k) => !CHAINS[k].testnet);
/** Mainnets first, then testnets and the simulator. */
export const ORDERED_CHAIN_KEYS: ChainKey[] = [...MAINNET_KEYS, ...CHAIN_KEYS.filter((k) => CHAINS[k].testnet)];

export function chainName(key: ChainKey): string {
  return CHAINS[key].name;
}

const DEX_NAMES: Record<Exclude<DexId, "mock">, string> = {
  "uniswap-v2": "Uniswap v2",
  "uniswap-v3": "Uniswap v3",
  "pancake-v2": "PancakeSwap v2",
  "pancake-v3": "PancakeSwap v3",
  jupiter: "Jupiter",
};

export function dexName(id: string | null | undefined): string {
  if (!id) return "—";
  if (id === "mock") return tNow("dex.simulator");
  return DEX_NAMES[id as Exclude<DexId, "mock">] ?? id;
}

const DEXSCREENER_SLUG: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "bsc", solana: "solana", sepolia: "sepolia" };

export function dexscreenerUrl(chain: ChainKey, address: string, topPairUrl?: string | null): string | null {
  if (topPairUrl) return topPairUrl;
  const slug = DEXSCREENER_SLUG[chain];
  return slug ? `https://dexscreener.com/${slug}/${address}` : null;
}

/** Cheap shape check before sending an address to the server; the server stays the authority. */
export function isValidAddress(chain: ChainKey, value: string): boolean {
  const kind = CHAINS[chain].kind;
  if (kind === "evm") return /^0x[0-9a-fA-F]{40}$/.test(value);
  if (kind === "solana") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
  return value.length >= 20;
}
