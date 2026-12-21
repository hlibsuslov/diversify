import { z } from "zod";

/** Which of a strategy's own limits stopped a buy (or made it wait). */
export const LIMIT_KINDS = ["slippage", "price_impact", "own_price", "stock_premium", "last_close_premium", "network_fee", "liquidity"] as const;
export const LimitKind = z.enum(LIMIT_KINDS);
export type LimitKind = z.infer<typeof LimitKind>;

/**
 * The limit a buy ran into, in numbers: what was measured against what the strategy allows.
 * - slippage: the price at the swap fell below the quote's floor; what it fell to isn't known (`measured` null).
 * - price_impact, own_price: the DEX quote's impact, and how far it pays below our own prices; both against the impact limit.
 * - stock_premium, last_close_premium: the DEX price over the share price, or over its last close.
 * - network_fee: the fee as a share of the buy. liquidity: the pool's size against the minimum (`unit` usd).
 */
export const LimitHit = z.object({
  kind: LimitKind,
  measured: z.number().nullable(),
  limit: z.number(),
  unit: z.enum(["pct", "usd"]),
});
export type LimitHit = z.infer<typeof LimitHit>;

/** How a buy that ran into the market is being tried again: how many tries so far, the next one, and when it gives its money back. */
export const RetryState = z.object({
  count: z.number().int(),
  /** Null when it isn't waiting for another try (it ended). */
  nextAt: z.string().nullable(),
  until: z.string(),
});
export type RetryState = z.infer<typeof RetryState>;
