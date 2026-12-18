import { CHAINS, type ChainKey } from "@diversify/shared";
import type { Config } from "../config.ts";
import type { Store } from "../db/store.ts";
import { KEY_PROVIDERS, type KeyField } from "./key-providers.ts";

/**
 * Service keys entered in the panel (the table of them is key-providers.ts): each installation uses its own, never shared, never
 * sent anywhere but to the provider itself. Kept in this installation's database (settings "providers"); returned only masked;
 * changed by the owner only. A value set in the environment wins over the panel's. A key whose provider says it applies at once is
 * handed to the running engine on save; the others are read at the next start. RPC endpoints are not kept here: they are the
 * owner's data sources (settings.sources.rpc), which apply at once and win over DIVERSIFY_RPC_* (ChainRegistry.rpcUrls).
 *
 * These are service credentials, not wallet keys: they give access to a provider's quota, never to funds.
 */
export type ProviderSettings = Partial<Record<KeyField, string>>;

const KEY = "providers";

export function providerSettings(store: Store): ProviderSettings {
  return store.getKv<ProviderSettings>(KEY) ?? {};
}

/** Merges a change: a string sets, null clears, a field not named stays as it was. */
export function saveProviderSettings(store: Store, patch: Partial<Record<KeyField, string | null>>): ProviderSettings {
  const next: ProviderSettings = { ...providerSettings(store) };
  for (const { field } of KEY_PROVIDERS) {
    const v = patch[field];
    if (v === null) delete next[field];
    else if (typeof v === "string" && v.trim()) next[field] = v.trim();
  }
  store.setKv(KEY, next);
  return next;
}

/** The configuration the engine starts with: the environment's values, then the panel's for what the environment left unset. */
export function applyProviderSettings(config: Config, store: Store): Config {
  const saved = providerSettings(store);
  const merged = { ...config };
  for (const { field } of KEY_PROVIDERS) merged[field] = config.fromEnv[field] ? config[field] : (saved[field] ?? config[field]);
  return merged;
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
