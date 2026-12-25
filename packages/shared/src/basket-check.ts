import { z } from "zod";
import { BasketItem, MAX_BASKET_ITEMS, MarketSource, PriceStatus, UnverifiedTokens } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { LiquidityGrade } from "./liquidity.ts";
import { AssetKind, PlacementState } from "./placement.ts";

/**
 * Checking a basket before it is saved (`POST /api/baskets/check`, the MCP tool `check_basket`; docs/design/agent-workbench.md, PR 8).
 * It stores nothing and starts no measurement. What it says saves, saves: `basket` is what POST /api/baskets takes, and both go through
 * one function (validateBasket). It says what is known about each token, never whether to buy it.
 */

/** Tokens the catalog doesn't know are read on their chain, so one check reads only so many. */
export const MAX_CHECKED_READS = 10;

export const BasketCheckItem = z
  .strictObject({
    /** A ticker (NVDA), a commodity (XAU, gold) or a crypto symbol: the engine picks the issuer's token and the chain. */
    asset: z.string().trim().min(1).max(40).optional(),
    /** With `asset`: what is meant when a coin and a share have the same letters (SUI). Without it such an item answers 409 `ambiguous`. */
    kind: AssetKind.optional(),
    /** Or one token by its address, or "cash", as in a basket. */
    token: BasketItem.shape.token.optional(),
    /** With `token`: its chain, when it is not the basket's own. */
    chain: ChainKey.optional(),
    alternatives: BasketItem.shape.alternatives,
    /** With the weights mode `manual` only. */
    weightBps: BasketItem.shape.weightBps.optional(),
  })
  .refine((i) => (i.asset === undefined) !== (i.token === undefined), "Give either asset, or token")
  .refine((i) => i.kind === undefined || i.asset !== undefined, "kind goes with asset")
  .refine(
    (i) => i.asset === undefined || (i.chain === undefined && !i.alternatives),
    "The engine picks the chain of an asset; name a token to pick it yourself",
  );
export type BasketCheckItem = z.infer<typeof BasketCheckItem>;

/**
 * manual: each item's own weightBps. Alone they are taken as they are; with cashBps, capBps or floorBps they are proportions.
 * equal: the same for every token. market_cap: in proportion to the market cap of the asset (a coin's from CoinGecko, a company's from SEC
 * EDGAR); one that isn't known is a refusal, never a guess. Inverse volatility waits for the price history it needs.
 */
export const WeightsMode = z.enum(["manual", "equal", "market_cap"]);
export type WeightsMode = z.infer<typeof WeightsMode>;

export const BasketCheckWeights = z.strictObject({
  mode: WeightsMode.default("manual"),
  /** The stablecoin share, added as the item "cash". */
  cashBps: z.number().int().min(0).max(9_999).default(0),
  /** The most and the least one token may have of the whole basket. */
  capBps: z.number().int().min(1).max(10_000).optional(),
  floorBps: z.number().int().min(1).max(10_000).optional(),
});
export type BasketCheckWeights = z.infer<typeof BasketCheckWeights>;

/** Whether manual weights are taken as they are: nothing asks to share them out again. */
export const weightsAsGiven = (w: BasketCheckWeights): boolean => w.mode === "manual" && w.cashBps === 0 && w.capBps === undefined && w.floorBps === undefined;

export const BasketCheckRequest = z
  .strictObject({
    /** The basket's own chain: where its stablecoin share is kept, and an item without a chain. */
    chain: ChainKey,
    items: z.array(BasketCheckItem).min(1).max(MAX_BASKET_ITEMS),
    weights: BasketCheckWeights.prefault({}),
    /** One typical batch over the whole basket, USD: a token is judged at its share of it. */
    amountUsd: z.number().positive().max(1_000_000),
    /** Where the money lands; without it moving money between chains is not counted. */
    deposit: z.strictObject({ chain: ChainKey, coin: z.enum(["USDT", "USDC"]) }).optional(),
  })
  .superRefine((r, ctx) => {
    for (const [i, item] of r.items.entries()) {
      const at = (field: string, message: string) => ctx.addIssue({ code: "custom", path: ["items", i, field], message });
      if (r.weights.mode === "manual" && item.weightBps === undefined) at("weightBps", "Manual weights need one for every item");
      if (r.weights.mode !== "manual" && item.weightBps !== undefined)
        at("weightBps", `Weights are worked out with the mode ${r.weights.mode}: leave weightBps out`);
      if (item.token === "cash" && !weightsAsGiven(r.weights)) at("token", "Give the stablecoin share as weights.cashBps here");
    }
  })
  .describe("A basket as it would be saved, by address or by asset, with its weights given or worked out. Read-only.");
export type BasketCheckRequest = z.infer<typeof BasketCheckRequest>;
export type BasketCheckInput = z.input<typeof BasketCheckRequest>;

/** One item of the request, in its order, and what is known about it. Null is "not known", with the reason beside it. */
export const BasketCheckRow = z.object({
  /** The ticker, the address or "cash", as asked. */
  asked: z.string(),
  /** The token of the item: as named, or the one the placement rules rank first. Null: none can be named, see `reason`. */
  chain: ChainKey.nullable(),
  token: z.string().nullable(),
  /** Why there is no token, or why it could not be read. */
  reason: z.string().nullable(),
  symbol: z.string().nullable(),
  name: z.string().nullable(),
  kind: AssetKind.nullable(),
  underlying: z.string().nullable(),
  weightBps: z.number().int().nullable(),
  /** Its share of `amountUsd`. */
  buyUsd: z.number().nullable(),
  /** The placement rules on this token at that size, and the token of the asset they rank first (null: none passes every rule). */
  placement: z
    .object({
      state: PlacementState.nullable(),
      reason: z.string(),
      best: z.object({ chain: ChainKey, token: z.string(), symbol: z.string(), issuer: z.string().nullable(), costPct: z.number().nullable() }).nullable(),
    })
    .nullable(),
  /** From the last stored quotes at that size. */
  liquidity: z
    .object({ grade: LiquidityGrade, reason: z.string().nullable(), comfortableUsd: z.number().nullable(), checkedAt: z.string().nullable() })
    .nullable(),
  /** Whether its DEX price is believed. */
  price: z.object({ status: PriceStatus.nullable(), reason: z.string().nullable(), usd: z.number().nullable() }).nullable(),
  /** The issuer stopped trading it; null for what is no tokenized share, or not known. */
  halted: z.boolean().nullable(),
  /** Why it may not be added to a basket: a known copy of a real token, or a share listed where the engine doesn't know the hours. */
  hold: z.object({ code: z.enum(["lookalike", "foreign_listing"]), reason: z.string() }).nullable(),
  /** Its address comes from a trusted source (placement rule 1). */
  verified: z.boolean().nullable(),
  /** The asset's, not the token's. */
  marketCap: z.object({ usd: z.number().nullable(), reason: z.string().nullable(), source: MarketSource.nullable(), asOf: z.string().nullable() }).nullable(),
});
export type BasketCheckRow = z.infer<typeof BasketCheckRow>;

export const BasketCheck = z.object({
  checkedAt: z.string(),
  /** Whether POST /api/baskets takes `basket` now. */
  saves: z.boolean(),
  /** The first fault, in the words saving would answer with; null when it saves. */
  refusal: z.object({ code: z.string(), message: z.string(), nextAction: z.string().nullable() }).nullable(),
  /** What to save, with a name. Null when no basket can be made of the items. */
  basket: z.object({ chain: ChainKey, items: z.array(BasketItem) }).nullable(),
  items: z.array(BasketCheckRow),
  /** Its tokens whose address no trusted source confirms: they save, and the answer to saving names them too. */
  unverified: UnverifiedTokens,
  notes: z.array(z.string()),
});
export type BasketCheck = z.infer<typeof BasketCheck>;
