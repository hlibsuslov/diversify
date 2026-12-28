import { CHAINS, type ChainKey, type ProviderKeyRole } from "@diversify/shared";
import { ArrowLeftRightIcon, ChartLineIcon, KeyRoundIcon, ListOrderedIcon, RouteIcon, type LucideIcon } from "lucide-react";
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
    removed: "settings.connections.items.jupiter.removed",
  },
  uniswap: {
    label: "settings.connections.items.uniswap.label",
    purpose: "settings.connections.items.uniswap.purpose",
    removed: "settings.connections.items.uniswap.removed",
  },
  kyber: {
    label: "settings.connections.items.kyber.label",
    purpose: "settings.connections.items.kyber.purpose",
    removed: "settings.connections.items.kyber.removed",
  },
  pyth: {
    label: "settings.connections.items.pyth.label",
    purpose: "settings.connections.items.pyth.purpose",
    removed: "settings.connections.items.pyth.removed",
  },
  relay: {
    label: "settings.connections.items.relay.label",
    purpose: "settings.connections.items.relay.purpose",
    removed: "settings.connections.items.relay.removed",
  },
  coingecko: {
    label: "settings.connections.items.coingecko.label",
    purpose: "settings.connections.items.coingecko.purpose",
    removed: "settings.connections.items.coingecko.removed",
  },
} as const satisfies Record<string, { label: MessageKey; purpose: MessageKey; removed: MessageKey }>;

const UNLOCK_ROLE = {
  swaps: "settings.connections.unlocks.swaps",
  transfers: "settings.connections.unlocks.transfers",
  prices: "settings.connections.unlocks.prices",
  ranking: "settings.connections.unlocks.ranking",
} as const satisfies Record<ProviderKeyRole, MessageKey>;

const ROLE_ICON = { swaps: ArrowLeftRightIcon, transfers: RouteIcon, prices: ChartLineIcon, ranking: ListOrderedIcon } as const satisfies Record<
  ProviderKeyRole,
  LucideIcon
>;

/** The picture of what a key is for; a key, for a role the panel does not know yet. */
export function roleIcon(item: ProviderItem): LucideIcon {
  const role = item.unlocks?.role;
  return role && Object.hasOwn(ROLE_ICON, role) ? ROLE_ICON[role] : KeyRoundIcon;
}

/** What a service key serves, as the server describes it: its role in words and the chains it matters on; null when there is nothing to say. */
export function describeUnlocks(item: ProviderItem, t: Translate): { role: string | null; chains: ChainKey[] } | null {
  if (!item.unlocks) return null;
  const role = Object.hasOwn(UNLOCK_ROLE, item.unlocks.role) ? t(UNLOCK_ROLE[item.unlocks.role]) : null;
  const chains = item.unlocks.chains.filter((c): c is ChainKey => Object.hasOwn(CHAINS, c));
  return role || chains.length > 0 ? { role, chains } : null;
}

export interface ProviderText {
  label: string;
  /** The chain's name, for an RPC item. */
  chain: string | null;
  purpose: string;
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
      removed: null,
    };
  }
  const known = Object.hasOwn(KEY_TEXT, item.id) ? KEY_TEXT[item.id as keyof typeof KEY_TEXT] : undefined;
  if (!known) return { label: item.label, chain: null, purpose: item.purpose, removed: null };
  return {
    label: t(known.label),
    chain: null,
    purpose: t(known.purpose),
    removed: t(known.removed),
  };
}
