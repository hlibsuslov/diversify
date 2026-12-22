import { z } from "zod";
import { ChainKey } from "./chains.ts";
import { FundType } from "./funds.ts";
import { AssetKind, MeasureWait, MinBuy, PlacementState, PlacementWhy } from "./placement.ts";

/**
 * The asset catalog for browsing: `GET /api/assets/catalog?kind&theme&buyUsd`. One row per asset, or per issuer for metal tokens (an
 * ounce at Paxos is not an ounce at Tether), with the way to buy it that the placement rules rank first. Read-only; the ranking is
 * rankPlacements' own (docs/ASSET_PLACEMENT.md, docs/adr/0012-asset-catalog.md).
 */

/** What a row is filed under. Funds: broad to other; metals and commodities: gold to commodity_basket. Stocks and coins have none. */
export const AssetTheme = z.enum([
  // etf
  "broad",
  "tech",
  "sectors",
  "dividends",
  "bonds",
  "regions",
  "commodities",
  "crypto",
  "leveraged",
  "other",
  // commodity
  "gold",
  "silver",
  "platinum",
  "palladium",
  "copper",
  "oil_gas",
  "uranium",
  "commodity_basket",
]);
export type AssetTheme = z.infer<typeof AssetTheme>;

/** The themes of a kind, in the order a client shows them. */
export const THEMES_OF_KIND: Readonly<Record<AssetKind, readonly AssetTheme[]>> = {
  crypto: [],
  stock: [],
  etf: ["broad", "tech", "sectors", "dividends", "bonds", "regions", "commodities", "crypto", "leveraged", "other"],
  commodity: ["gold", "silver", "platinum", "palladium", "copper", "oil_gas", "uranium", "commodity_basket"],
};

/**
 * What stands behind a token or fund. `physical`: the metal or coin itself, stored; `futures`: contracts, which drift from the spot
 * price as they are rolled; `miners`: shares of companies that mine it, not the metal; `derivatives`: swaps and options.
 */
export const AssetHolds = z.enum(["physical", "futures", "miners", "shares", "bonds", "derivatives"]);
export type AssetHolds = z.infer<typeof AssetHolds>;

export const AssetUnit = z.object({
  /** What one token counts as before `perToken`. */
  of: z.enum(["troy_ounce", "gram", "share", "coin"]),
  /** How many of them one token is now (a share multiplier: dividends, splits); null when the issuer doesn't say. */
  perToken: z.number().positive().nullable(),
});
export type AssetUnit = z.infer<typeof AssetUnit>;

export const AssetCatalogOption = z.object({
  issuer: z.string().nullable(),
  chain: ChainKey,
  address: z.string(),
  symbol: z.string(),
  state: PlacementState,
  /** One buy of `buyUsd`: impact, venue and network fees. Null: not measured at this size. */
  costUsd: z.number().nullable(),
  costPct: z.number().nullable(),
  minBuy: MinBuy.nullable(),
});
export type AssetCatalogOption = z.infer<typeof AssetCatalogOption>;

export const AssetCatalogRow = z.object({
  /** Stable key of the row: "etf:SPY", "commodity:gold:paxos". */
  id: z.string(),
  kind: AssetKind,
  theme: AssetTheme.nullable(),
  /** Machine key of what it follows ("gold", "sp500", "us_tbills"); a stock's or coin's is its ticker. */
  underlying: z.string(),
  /** In English: "Gold", "S&P 500". */
  underlyingName: z.string(),
  /** The fund's or share's ticker, the token's symbol for tokens and coins. */
  ticker: z.string(),
  name: z.string(),
  instrument: z.enum(["token", "fund", "share", "coin"]),
  /** Funds only. */
  fund: FundType.nullable(),
  holds: AssetHolds.nullable(),
  unit: AssetUnit,
  /** Times the underlying's daily move: 1 for an ordinary fund, 3, -1. Anything but 1 is reset daily and drifts over time. */
  leverage: z.number(),
  /** What `POST /api/assets/placement` takes to open this asset. */
  open: z.union([z.object({ query: z.string() }), z.object({ chain: ChainKey, token: z.string() })]),
  /** The option that passes every rule at the lowest cost; null when none does, or none can be told yet. */
  best: AssetCatalogOption.nullable(),
  /** The first option in rank order, `best` included: what a row without a best is waiting for or refused by (`why`). */
  candidate: AssetCatalogOption.nullable(),
  /** Why there is no best; null with one. `not_measured`: no quote yet, never a guess. */
  why: PlacementWhy.nullable(),
  /** How many tokens (issuers and chains) it has here. */
  options: z.number().int(),
  /** The candidate's measurement: when, whether the US session was open, and whether it waits in the queue. */
  checkedAt: z.string().nullable(),
  session: z.enum(["open", "closed"]).nullable(),
  queued: z.boolean(),
  position: z.number().int().nullable(),
  wait: MeasureWait.nullable().default(null),
  /** The candidate against its share price, %; null without one, and for metal tokens. */
  premiumPct: z.number().nullable(),
});
export type AssetCatalogRow = z.infer<typeof AssetCatalogRow>;

export const AssetCatalogQuery = z.object({
  kind: AssetKind,
  /** Left out: every theme but leveraged and inverse funds. */
  theme: AssetTheme.optional(),
  /** One buy, USD. */
  buyUsd: z.coerce.number().positive().max(1_000_000).default(5),
  /** As in a placement: the strategy whose fees are counted. */
  strategyId: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
export type AssetCatalogQuery = z.infer<typeof AssetCatalogQuery>;

export const AssetCatalog = z.object({
  kind: AssetKind,
  theme: AssetTheme.nullable(),
  buyUsd: z.number(),
  /** The kind's themes that have a row, in order, with how many. */
  themes: z.array(z.object({ theme: AssetTheme, count: z.number().int() })),
  rows: z.array(AssetCatalogRow),
  /** Rows of this kind and theme on every page. */
  total: z.number().int(),
  /** The US stock market now; null for crypto. */
  session: z.enum(["open", "closed"]).nullable(),
  /** The date of the fund directory the funds are told by; null for crypto. */
  fundsAsOf: z.string().nullable(),
});
export type AssetCatalog = z.infer<typeof AssetCatalog>;
