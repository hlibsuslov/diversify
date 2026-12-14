import { CHAINS, type ChainKey } from "@diversify/shared";
import type { Config } from "../config.ts";
import type { Store } from "../db/store.ts";

/**
 * Provider settings entered in the panel (RPC endpoints, API keys of Jupiter, Uniswap, Pyth, CoinGecko): each installation uses its own,
 * never shared, never sent anywhere but to the provider itself. Kept in this installation's database (settings "providers");
 * returned only masked; changed by the owner only. A value set in the environment wins over the panel's. They take effect at the
 * next start: the RPC pools and clients are built from them then.
 *
 * These are service credentials, not wallet keys: they give access to a provider's quota, never to funds.
 */
export interface ProviderSettings {
  rpc?: Partial<Record<ChainKey, string[]>>;
  jupiterApiKey?: string;
  uniswapApiKey?: string;
  pythApiKey?: string;
  coingeckoApiKey?: string;
}

const KEY = "providers";

export function providerSettings(store: Store): ProviderSettings {
  return store.getKv<ProviderSettings>(KEY) ?? {};
}

/** Merges a change: a string sets, null clears; an RPC list replaces the chain's list ([] clears it). */
export function saveProviderSettings(
  store: Store,
  patch: {
    rpc?: Partial<Record<ChainKey, string[]>>;
    jupiterApiKey?: string | null;
    uniswapApiKey?: string | null;
    pythApiKey?: string | null;
    coingeckoApiKey?: string | null;
  },
): ProviderSettings {
  const cur = providerSettings(store);
  const next: ProviderSettings = { ...cur, rpc: { ...cur.rpc } };
  for (const [chain, urls] of Object.entries(patch.rpc ?? {}) as [ChainKey, string[]][]) {
    if (urls.length) next.rpc![chain] = urls;
    else delete next.rpc![chain];
  }
  for (const k of ["jupiterApiKey", "uniswapApiKey", "pythApiKey", "coingeckoApiKey"] as const) {
    const v = patch[k];
    if (v === null) delete next[k];
    else if (typeof v === "string" && v.trim()) next[k] = v.trim();
  }
  store.setKv(KEY, next);
  return next;
}

/** The configuration the engine starts with: the environment's values, then the panel's for what the environment left unset. */
export function applyProviderSettings(config: Config, store: Store): Config {
  const p = providerSettings(store);
  const rpc = { ...config.rpc };
  for (const [chain, urls] of Object.entries(p.rpc ?? {}) as [ChainKey, string[]][]) {
    if (!config.fromEnv.rpc[chain] && urls.length) rpc[chain] = urls;
  }
  return {
    ...config,
    rpc,
    jupiterApiKey: config.fromEnv.jupiterApiKey ? config.jupiterApiKey : (p.jupiterApiKey ?? config.jupiterApiKey),
    uniswapApiKey: config.fromEnv.uniswapApiKey ? config.uniswapApiKey : (p.uniswapApiKey ?? config.uniswapApiKey),
    pythApiKey: config.fromEnv.pythApiKey ? config.pythApiKey : (p.pythApiKey ?? config.pythApiKey),
    coingeckoApiKey: config.fromEnv.coingeckoApiKey ? config.coingeckoApiKey : (p.coingeckoApiKey ?? config.coingeckoApiKey),
  };
}

/** A key shown as its last four characters; an RPC URL as its host (paths and queries often carry a key). */
export const maskKey = (key: string) => (key.length <= 8 ? "••••" : `••••${key.slice(-4)}`);
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    const hidden = u.pathname.length > 1 || u.search.length > 0;
    return `${u.protocol}//${u.host}${hidden ? "/••••" : ""}`;
  } catch {
    return "••••";
  }
}

export function validRpcUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "wss:";
  } catch {
    return false;
  }
}

export const RPC_CHAINS: ChainKey[] = (Object.keys(CHAINS) as ChainKey[]).filter((c) => c !== "mock");
