/**
 * The owner's words for a liquidity or readiness status (packages/shared/src/liquidity-status.ts decides the key, tone and action;
 * the words come from the translations). No React here, so it is tested on its own (test/liquidity-status.test.ts).
 */
import {
  type AssetReadiness,
  CHAINS,
  type ChainKey,
  type LiquidityStatusKey,
  liquidityStatusAdvice,
  readinessStatusKey,
  type StatusAction,
  type StatusTone,
} from "@diversify/shared";
import type { Translate } from "@/lib/i18n";

export interface StatusWords {
  key: LiquidityStatusKey;
  tone: StatusTone;
  action: StatusAction;
  label: string;
  meaning: string;
  todo: string | null;
}

export function statusWords(key: LiquidityStatusKey, t: Translate, chain?: ChainKey | null): StatusWords {
  const a = liquidityStatusAdvice(key, chain);
  const todo = t(`liquidity.status.${key}.todo`);
  return {
    key,
    tone: a.tone,
    action: a.action,
    label: t(`liquidity.status.${key}.label`),
    meaning: t(`liquidity.status.${key}.meaning`, { chain: chain ? CHAINS[chain].name : t("liquidity.status.thisChain") }),
    todo: todo === "" ? null : todo,
  };
}

/** Actions that open the basket: another issuer or chain, a lower weight, or removing the token are all the owner's choice there. */
export const OPENS_BASKET: ReadonlySet<StatusAction> = new Set<StatusAction>(["change_placement", "buy_smaller"]);

/** Where a basket token sits: its chain, and the basket that holds it (null when none of the strategy's baskets is known to). */
export interface TokenPlace {
  chain: ChainKey;
  basketId: string | null;
}

/**
 * What a group of tokens that wait for one reason should tell the owner at once: one advice per distinct status that needs them
 * (tone "attention"), with the chain named, and the basket to open, when every token behind it shares one. Normal waiting says
 * nothing more.
 */
export function attentionAdvice(
  assets: readonly Pick<AssetReadiness, "token" | "state" | "hold">[],
  placeOf: (token: string) => TokenPlace,
  t: Translate,
): (StatusWords & { basketId: string | null })[] {
  const byKey = new Map<LiquidityStatusKey, { chains: Set<ChainKey>; baskets: Set<string | null> }>();
  for (const a of assets) {
    const key = readinessStatusKey(a.state, a.hold?.code);
    if (liquidityStatusAdvice(key).tone !== "attention") continue;
    const seen = byKey.get(key) ?? { chains: new Set<ChainKey>(), baskets: new Set<string | null>() };
    const place = placeOf(a.token);
    seen.chains.add(place.chain);
    seen.baskets.add(place.basketId);
    byKey.set(key, seen);
  }
  return [...byKey].map(([key, { chains, baskets }]) => ({
    ...statusWords(key, t, chains.size === 1 ? [...chains][0] : null),
    basketId: baskets.size === 1 ? ([...baskets][0] ?? null) : null,
  }));
}
