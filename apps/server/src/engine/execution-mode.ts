import { SMALL_CHANGE_USD, type BasketItem, type ExecutionMode, type FeePolicy, type MaxAssetsPerBuy } from "@diversify/shared";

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
 * every token to keep its share, and the adaptive and economy modes accumulate for the number of tokens the owner set. "auto" asks for
 * as many tokens as the fee allows, in every mode: money never waits because it is spread too thin (ADR 0016).
 */
export const holdsSmallLegs = (s: ModeSettings): boolean => s.maxAssetsPerBuy === "all" || (s.maxAssetsPerBuy !== "auto" && s.executionMode !== "instant");

/** Whether money kept for a token gathers until it is worth a buy (and goes along with one), rather than being tried at any size. */
export const gathers = (s: ModeSettings): boolean => s.maxAssetsPerBuy === "all" || s.executionMode !== "instant";

/** The share of a buy its network fee may take when a leg is planned: economy asks for half of what the strategy tolerates. */
export const planFeePct = (s: ModeSettings): number => (s.executionMode === "economy" ? s.maxFeePct / 2 : s.maxFeePct);

/**
 * "auto" counts a buy as worth making when its network fee is at most this part of the limit the mode plans with (ADR 0024: a buy of
 * $0.04 is a transaction, a quote and a rate-limit slot for very little), or, where the fee is a cent or less, when the buy is at least
 * WORTH_BUY_USD and within the limit (ADR 0034: a quarter then saves fractions of a cent and leaves most of the basket out). The limit
 * itself is not changed: a pot that can't make one such buy still buys one token within it.
 */
const WORTH_FEE_SHARE = 4;
const WORTH_BUY_USD = 0.1;
export function worthFeePct(s: ModeSettings, feeUsd: number): number {
  const plan = planFeePct(s);
  const share = plan / WORTH_FEE_SHARE;
  if (!(feeUsd <= SMALL_CHANGE_USD)) return share;
  return Math.min(plan, Math.max(share, (100 * feeUsd) / WORTH_BUY_USD));
}

interface FeeSettings extends ModeSettings {
  feePolicy?: FeePolicy | undefined;
  maxLegFeePct?: number | null | undefined;
}

/** Whether the batch's fee budget is shared by its buys (portfolio, hybrid) rather than each buy held to it alone. */
export const pooledFees = (s: FeeSettings): boolean => (s.feePolicy ?? "individual") !== "individual";

/**
 * The most one buy's fee may be of it, %: the plan's limit for an individual policy; for a shared budget the owner's per-buy cap, or
 * three times maxFeePct, never more than the schema's 50% and never less than the plan's own limit.
 */
export const legFeePct = (s: FeeSettings): number => {
  const plan = planFeePct(s);
  if (!pooledFees(s)) return plan;
  return Math.max(plan, Math.min(50, s.maxLegFeePct ?? 3 * s.maxFeePct));
};

/** The tokens a basket item can be bought as: the item's own token first, then the alternatives the owner listed, in order. */
export const representations = (item: Pick<BasketItem, "token" | "alternatives">): string[] => [item.token, ...(item.alternatives ?? [])];
