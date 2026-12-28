import { z } from "zod";
import { BaseUnits, MAX_BASKET_ITEMS } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { TradabilitySummary, TradingStatus } from "./trading-status.ts";

/**
 * Whether a token can actually be bought, and sold back, for a given amount: measured from quotes (stablecoin → token → stablecoin,
 * never executed), not from pool TVL. UNKNOWN never means "no liquidity": it means it couldn't be told.
 */
export const TradabilityStatus = z.enum([
  "TRADABLE",
  "TRADABLE_WITH_LIMITS",
  "INSUFFICIENT_LIQUIDITY",
  "EXCESSIVE_PRICE_IMPACT",
  "NO_BUY_ROUTE",
  "NO_SELL_ROUTE",
  "MARKET_CLOSED",
  "REFERENCE_PRICE_UNAVAILABLE",
  "STALE_DATA",
  "PROVIDER_UNAVAILABLE",
  "ACCESS_RESTRICTED",
  "HALTED",
  "INSUFFICIENT_GAS",
  "UNKNOWN",
]);
export type TradabilityStatus = z.infer<typeof TradabilityStatus>;

/**
 * Statuses that say something about the token at that size: it doesn't fill, or can't be bought or sold. The others (a closed
 * market, a venue that didn't answer, no reference price, our own gas, UNKNOWN) say nothing about its liquidity: they read as
 * "not measured", never as "no liquidity".
 */
export const NO_FILL_STATUSES: ReadonlySet<string> = new Set<TradabilityStatus>([
  "INSUFFICIENT_LIQUIDITY",
  "EXCESSIVE_PRICE_IMPACT",
  "NO_BUY_ROUTE",
  "NO_SELL_ROUTE",
  "ACCESS_RESTRICTED",
  "HALTED",
]);

/** Quoted, but nothing says what the share costs now: a strategy with a premium limit waits. What the quotes cost still stands. */
export const NO_SHARE_PRICE_STATUSES: ReadonlySet<string> = new Set<TradabilityStatus>(["MARKET_CLOSED", "REFERENCE_PRICE_UNAVAILABLE"]);

/**
 * The size was quoted both ways, whatever is known of the share's price. A venue that is shut itself has the same MARKET_CLOSED and no
 * way back: that is no quote.
 */
export function quotedBothWays(s: Pick<z.infer<typeof SizeAssessment>, "status" | "buy" | "roundTripCostPct">): boolean {
  if (s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS") return true;
  return NO_SHARE_PRICE_STATUSES.has(s.status) && s.buy?.executable === true && s.roundTripCostPct !== null;
}

/** One buy when no strategy says how large its batches are, USD: what costs are shown for, and what a quick check asks about. */
export const DEFAULT_BUY_USD = 5;

export const VenueQuote = z.object({
  /** jupiter-metis, jupiter-order, uniswap-v3, kyberswap, cow (a price only: PRICE_ONLY_VENUES), … */
  source: z.string(),
  router: z.string().nullable(),
  /** Whether this engine can execute through it. */
  executable: z.boolean(),
  amountOut: BaseUnits.nullable(),
  priceImpactBps: z.number().nullable(),
  /** Why there is no amount: no route, the venue failed, or a price too far from our own to count as a route. */
  error: z.string().nullable(),
  /** Whether the venue proved its own price by simulating the swap: false, it couldn't. Absent: it doesn't say. */
  verified: z.boolean().optional(),
});
export type VenueQuote = z.infer<typeof VenueQuote>;

/**
 * One way a pot in another stablecoin reaches the token at this size: straight to it, or through the chain's hub asset (Solana: USDC,
 * which market makers quote stocks against; see the engine's conversion). Quotes only, both executable when listed.
 */
export const PathQuote = z.object({
  /** The stablecoin the pot pays with. */
  from: z.string(),
  fromSymbol: z.string(),
  route: z.enum(["direct", "via_hub"]),
  /** The hub asset, for via_hub. */
  hub: z.string().nullable(),
  amountOut: BaseUnits.nullable(),
  /** What it pays less than the buy from the quote asset, % (negative: more). Null without a quote. */
  costPct: z.number().nullable(),
  /** Of the paths from this stablecoin, the one the engine would take (the larger output). */
  best: z.boolean(),
  error: z.string().nullable(),
});
export type PathQuote = z.infer<typeof PathQuote>;

export const SizeAssessment = z.object({
  usd: z.number(),
  /** The input actually quoted (base units of the quote asset). */
  amountIn: BaseUnits,
  status: TradabilityStatus,
  reason: z.string().nullable(),
  /** The executable buy route. */
  buy: VenueQuote.nullable(),
  /** Selling back what the buy would get, through the executable route: the way out. */
  sell: VenueQuote.nullable(),
  /** What venues the engine only reads offered for the same buy (an RFQ maker may price far better than the AMM route). */
  alternatives: z.array(VenueQuote),
  /** In and straight back out, as a share of the input (spread, impact and venue fees together; network fees not included). */
  roundTripCostPct: z.number().nullable(),
  /** The buy's price against the reference share price (tokenized stocks); null without one. */
  referenceDeviationPct: z.number().nullable(),
  /** Tokenized stocks: how a pot in each other stablecoin of the chain reaches the token, directly or through the hub. */
  paths: z.array(PathQuote).optional(),
  /** When this size was quoted, when it differs from the assessment's (a size kept from an earlier try: ADR 0007). */
  checkedAt: z.string().optional(),
});

export const Tradability = z.object({
  chain: ChainKey,
  token: z.string(),
  symbol: z.string().nullable(),
  quoteAsset: z.string(),
  /** When the quotes were taken (they age fast). */
  checkedAt: z.string(),
  sizes: z.array(SizeAssessment),
  /** The largest size of the ladder that is TRADABLE or TRADABLE_WITH_LIMITS, USD; null when none. */
  maxTradableUsd: z.number().nullable(),
  /** The status at the smallest size quoted; larger sizes are in `sizes`, the largest that works in maxTradableUsd. */
  status: TradabilityStatus,
  /**
   * The last quick check (AvailabilityCheck): one size, quoted at its own `checkedAt`. Kept beside the measurement, never in it: placement,
   * the slice cap and the liquidity profile read `sizes` alone. A token only checked quickly has no sizes, and counts as not measured.
   */
  quick: SizeAssessment.optional(),
});
export type Tradability = z.infer<typeof Tradability>;

export const TradabilityRequest = z.strictObject({
  chain: ChainKey,
  tokens: z.array(z.string().min(1)).min(1).max(MAX_BASKET_ITEMS),
  /** USD sizes to quote; default [1, 10, 100]. At most 11. */
  sizesUsd: z.array(z.number().positive().max(1_000_000)).min(1).max(11).optional(),
  /** Above this price impact a size is EXCESSIVE_PRICE_IMPACT (default 300 = 3%). */
  maxImpactBps: z.number().int().min(1).max(10_000).optional(),
});

/** A long task (many quotes): started, then read by id until done. */
export const Operation = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.enum(["running", "done", "failed", "interrupted"]),
  progress: z.object({ done: z.number().int(), total: z.number().int() }),
  result: z.unknown().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Operation = z.infer<typeof Operation>;

/**
 * Every token of one underlying share in the catalog, by issuer and chain: different instruments (issuer, rights, liquidity), never
 * merged into one. `tradability` is the last assessment, or null when the token was never assessed ("not checked yet").
 */
export const AssetRepresentationGroup = z.object({
  underlying: z.string(),
  /** The company's name where a token's name says it. */
  name: z.string().nullable().default(null),
  isin: z.string().nullable(),
  representations: z.array(
    z.object({
      chain: ChainKey,
      address: z.string(),
      symbol: z.string(),
      provider: z.string(),
      multiplier: z.number().nullable(),
      halted: z.boolean(),
      liquidityUsd: z.number().nullable(),
      /** The last assessment: its raw status (TRADABLE, MARKET_CLOSED, …) and the catalog's reading of it (tradingStatus). Null: not checked yet. */
      tradability: TradabilitySummary.omit({ status: true }).extend({ status: z.string(), tradingStatus: TradingStatus }).nullable(),
    }),
  ),
});
export type AssetRepresentationGroup = z.infer<typeof AssetRepresentationGroup>;

/**
 * For each tokenized stock of a basket, the other tokens of the same share on the same chain (another issuer: xStocks, Ondo, bStocks, Backpack)
 * that are not listed for the item yet: what may be added as its fallbacks (BasketItem.alternatives). The strategy buys the first
 * listed token that is not set aside, so a fallback only buys while the item's own token can't. Read from the catalog, no quotes.
 */
export const BasketAlternatives = z.object({
  basketId: z.string(),
  items: z.array(
    z.object({
      token: z.string(),
      symbol: z.string().nullable(),
      ticker: z.string(),
      provider: z.string(),
      /** Alternatives the item already lists. */
      listed: z.array(z.string()),
      /** Whether the item can take more (at most MAX_ALTERNATIVES). */
      room: z.number().int(),
      suggestions: z.array(
        z.object({
          token: z.string(),
          symbol: z.string(),
          provider: z.string(),
          halted: z.boolean(),
          liquidityUsd: z.number().nullable(),
          /** The token's last assessment, as in representations; null: not assessed yet. */
          tradability: TradabilitySummary.omit({ status: true }).extend({ status: z.string(), tradingStatus: TradingStatus }).nullable(),
          /** What to know before adding it (Ondo: bought with USDC through the order venue, mostly in US market hours). */
          note: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type BasketAlternatives = z.infer<typeof BasketAlternatives>;

/** What this installation can do: chains, venues (executable or quotes only), reference sources, issuers in its catalog. */
export const Capabilities = z.object({
  chains: z.array(
    z.object({
      chain: ChainKey,
      enabled: z.boolean(),
      venues: z.array(z.object({ id: z.string(), executable: z.boolean(), note: z.string() })),
    }),
  ),
  referencePrices: z.array(
    z.object({
      id: z.string(),
      configured: z.boolean(),
      /** Whether this source prices stocks in pre-market and after-hours (without one, EXTENDED_HOURS buys behave like STRICT_MARKET_HOURS). */
      extendedHours: z.boolean().default(false),
      /** Whether it prices the share overnight (20:00 to 04:00 New York) too: the issuer's 24/5 quote, counted only while it moves. */
      overnight: z.boolean().default(false),
      note: z.string(),
    }),
  ),
  issuers: z.array(z.object({ provider: z.string(), chain: ChainKey, tokens: z.number().int(), withLiquidity: z.number().int() })),
  features: z.array(z.string()),
});
export type Capabilities = z.infer<typeof Capabilities>;

/** Start a coverage benchmark of a chain (see the server's engine/benchmark.ts). */
export const BenchmarkRequest = z.strictObject({
  chain: ChainKey,
  assetClass: z.enum(["stock", "any"]).default("stock"),
  /** How many catalog tokens to quote (seeded random sample of the whole catalog). */
  sample: z.number().int().min(1).max(300).default(60),
  /** The same seed picks the same tokens: repeat a run to compare before and after. */
  seed: z.number().int().min(0).max(2_147_483_647).default(20261214),
  sizesUsd: z.array(z.number().positive().max(1_000_000)).min(1).max(6).default([1, 10, 100]),
});

export const BenchmarkReport = z.object({
  id: z.string(),
  chain: ChainKey,
  startedAt: z.string(),
  finishedAt: z.string(),
  options: z.object({ chain: ChainKey, assetClass: z.enum(["stock", "any"]), sample: z.number().int(), seed: z.number().int(), sizesUsd: z.array(z.number()) }),
  /** The whole catalog of the chain, per issuer: tokens, with a price, with market data, with an icon. */
  catalog: z.array(
    z.object({ provider: z.string(), tokens: z.number().int(), withPrice: z.number().int(), withLiquidityData: z.number().int(), withIcon: z.number().int() }),
  ),
  sampled: z.number().int(),
  bySize: z.array(
    z.object({
      usd: z.number(),
      counts: z.record(z.string(), z.number().int()),
      /** TRADABLE + TRADABLE_WITH_LIMITS. */
      usable: z.number().int(),
      medianRoundTripPct: z.number().nullable(),
    }),
  ),
  betterElsewhere: z.number().int(),
  usable: z.array(z.object({ token: z.string(), symbol: z.string().nullable(), maxTradableUsd: z.number().nullable() })),
  errors: z.number().int(),
});
export type BenchmarkReport = z.infer<typeof BenchmarkReport>;
