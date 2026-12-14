import type { BasketItem, ExecutionMode, MaxAssetsPerBuy } from "@diversify/shared";

/**
 * How a strategy's execution mode and its "most tokens per batch" turn into planning rules (see ExecutionMode in @diversify/shared).
 * One place, so the scheduler, the readiness view and the previews can't disagree about what a leg that is too small to buy does.
 */

interface ModeSettings {
  executionMode: ExecutionMode;
  maxAssetsPerBuy: MaxAssetsPerBuy;
  maxFeePct: number;
}

/**
 * Whether a leg smaller than the smallest buy worth its fee is held (its money kept in the pot for its token, and the other
 * legs keep their own shares) instead of dropped (its share goes to the other legs, the token left out is owed it). "all" asks for
 * every token to keep its share, and the adaptive and economy modes accumulate what is not worth buying yet; instant, with a
 * number or "auto", is what strategies did before these settings.
 */
export const holdsSmallLegs = (s: ModeSettings): boolean => s.maxAssetsPerBuy === "all" || s.executionMode !== "instant";

/** The share of a buy its network fee may take when a leg is planned: economy asks for half of what the strategy tolerates. */
export const planFeePct = (s: ModeSettings): number => (s.executionMode === "economy" ? s.maxFeePct / 2 : s.maxFeePct);

/** The tokens a basket item can be bought as: the item's own token first, then the alternatives the owner listed, in order. */
export const representations = (item: Pick<BasketItem, "token" | "alternatives">): string[] => [item.token, ...(item.alternatives ?? [])];
