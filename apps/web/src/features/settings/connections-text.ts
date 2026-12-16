import { CHAINS } from "@diversify/shared";
import type { ProviderItem } from "@/hooks/use-providers";
import { chainName } from "@/lib/chains";
import type { MessageKey, Translate } from "@/lib/i18n";
import { chainOf } from "./connections-model";

/**
 * The words the panel knows for each service key, in the owner's language, keyed by the provider id the server sends.
 * The server's English (routes-providers.ts) is the fallback for a provider the panel does not know yet.
 */
const KEY_TEXT = {
  jupiter: {
    label: "settings.connections.items.jupiter.label",
    purpose: "settings.connections.items.jupiter.purpose",
    freeTier: "settings.connections.items.jupiter.freeTier",
    removed: "settings.connections.items.jupiter.removed",
  },
  uniswap: {
    label: "settings.connections.items.uniswap.label",
    purpose: "settings.connections.items.uniswap.purpose",
    freeTier: "settings.connections.items.uniswap.freeTier",
    removed: "settings.connections.items.uniswap.removed",
  },
  pyth: {
    label: "settings.connections.items.pyth.label",
    purpose: "settings.connections.items.pyth.purpose",
    freeTier: "settings.connections.items.pyth.freeTier",
    removed: "settings.connections.items.pyth.removed",
  },
  coingecko: {
    label: "settings.connections.items.coingecko.label",
    purpose: "settings.connections.items.coingecko.purpose",
    freeTier: "settings.connections.items.coingecko.freeTier",
    removed: "settings.connections.items.coingecko.removed",
  },
} as const satisfies Record<string, { label: MessageKey; purpose: MessageKey; freeTier: MessageKey; removed: MessageKey }>;

/** Keys the running engine takes as soon as they are saved (routes-providers.ts rebuilds the drivers); the others wait for a restart. */
export const APPLIES_AT_ONCE = new Set(["jupiter", "uniswap"]);

export interface ProviderText {
  label: string;
  /** The chain's name, for an RPC item. */
  chain: string | null;
  purpose: string;
  freeTier: string;
  getItAt: string;
  /** What changes when a saved key is removed; null when the panel has no words for it. */
  removed: string | null;
}

export function describeProvider(item: ProviderItem, t: Translate): ProviderText {
  const chain = chainOf(item.id);
  if (chain && Object.hasOwn(CHAINS, chain)) {
    const name = chainName(chain);
    return {
      label: t("settings.connections.rpcLabel", { chain: name }),
      chain: name,
      purpose: t("settings.connections.items.rpc.purpose"),
      freeTier: t("settings.connections.items.rpc.freeTier"),
      getItAt: t("settings.connections.items.rpc.getItAt"),
      removed: null,
    };
  }
  const known = Object.hasOwn(KEY_TEXT, item.id) ? KEY_TEXT[item.id as keyof typeof KEY_TEXT] : undefined;
  if (!known) return { label: item.label, chain: null, purpose: item.purpose, freeTier: item.freeTier, getItAt: item.getItAt, removed: null };
  return {
    label: t(known.label),
    chain: null,
    purpose: t(known.purpose),
    freeTier: t(known.freeTier),
    getItAt: item.getItAt,
    removed: t(known.removed),
  };
}
