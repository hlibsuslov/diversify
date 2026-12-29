import { z } from "zod";
import { CHAINS, ChainKey } from "./chains.ts";
import { FUND_TICKERS, type FundInfo, fundOf } from "./funds.ts";
import { softLimitPct } from "./soft-limit.ts";
import { NO_FILL_STATUSES, NO_SHARE_PRICE_STATUSES, quotedBothWays, type SizeAssessment, type Tradability } from "./tradability.ts";
import { type LaneAsset, type LaneRoute, type StableCoin, lanePaths, minTransferUsd, routeCostUsd } from "./lanes.ts";

/**
 * Asset placement: for an asset the owner wants in a basket, which issuer's token on which chain to buy. The owner chooses what
 * (kind, then the asset, then, if they care, the issuer); the engine chooses where, by rules that come first and cost that comes
 * second. See docs/ASSET_PLACEMENT.md; the rules are binding (AGENTS.md, "Asset placement").
 *
 * This file is pure: classification, the rules, the ranking. The server gathers the inputs (engine/placement.ts).
 */

export const AssetKind = z.enum(["crypto", "stock", "etf", "commodity"]);
export type AssetKind = z.infer<typeof AssetKind>;

/** Tickers of the funds issuers tokenize (funds.ts); a token carries its own answer, fundOf. */
export const ETF_TICKERS: ReadonlySet<string> = FUND_TICKERS;

/**
 * Gold and other commodities as tokens, by the address their issuer publishes: never found by symbol (look-alikes abound).
 * `native: false` marks the issuer's own bridged copies (LayerZero OFT): listed by the issuer, still behind a bridge.
 * PAXG on Solana is Paxos' own Token-2022 issuance ("a Solana-native PAXG token"), not a copy.
 * Sources (read 2026-12-22): USDT0 deployments https://docs.usdt0.to/api/deployments, Paxos
 * https://docs.paxos.com/guides/stablecoin/paxg/mainnet.md and https://www.paxos.com/blog/bringing-paxg-to-solana, Matrixdock
 * https://www.matrixdock.com/xaum. Second source for each: CoinGecko's platforms; symbol and decimals read on chain the same day.
 */
export const COMMODITY_TOKENS: readonly {
  chain: ChainKey;
  address: string;
  symbol: string;
  issuer: string;
  underlying: string;
  name: string;
  native: boolean;
}[] = [
  {
    chain: "ethereum",
    address: "0x68749665ff8d2d112fa859aa293f07a622782f38",
    symbol: "XAUt",
    issuer: "tether",
    underlying: "XAU",
    name: "Tether Gold",
    native: true,
  },
  {
    chain: "bsc",
    address: "0x21caef8a43163eea865baee23b9c2e327696a3bf",
    symbol: "XAUt0",
    issuer: "tether",
    underlying: "XAU",
    name: "Tether Gold",
    native: false,
  },
  {
    chain: "solana",
    address: "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P",
    symbol: "XAUt0",
    issuer: "tether",
    underlying: "XAU",
    name: "Tether Gold",
    native: false,
  },
  {
    chain: "ethereum",
    address: "0x45804880de22913dafe09f4980848ece6ecbaf78",
    symbol: "PAXG",
    issuer: "paxos",
    underlying: "XAU",
    name: "PAX Gold",
    native: true,
  },
  {
    chain: "solana",
    address: "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
    symbol: "PAXG",
    issuer: "paxos",
    underlying: "XAU",
    name: "PAX Gold",
    native: true,
  },
  {
    chain: "ethereum",
    address: "0x2103e845c5e135493bb6c2a4f0b8651956ea8682",
    symbol: "XAUm",
    issuer: "matrixdock",
    underlying: "XAU",
    name: "Matrixdock Gold",
    native: true,
  },
  {
    chain: "bsc",
    address: "0x23ae4fd8e7844cdbc97775496ebd0e8248656028",
    symbol: "XAUm",
    issuer: "matrixdock",
    underlying: "XAU",
    name: "Matrixdock Gold",
    native: true,
  },
  {
    chain: "solana",
    address: "5aLhp9VnUEKcsdtkfsf2DUgpJfomx7GmYVny24dHUZoB",
    symbol: "XAUm",
    issuer: "matrixdock",
    underlying: "XAU",
    name: "Matrixdock Gold",
    native: true,
  },
];

/** Names an owner may type for a commodity's underlying. */
export const COMMODITY_ALIASES: Readonly<Record<string, string>> = { XAU: "XAU", GOLD: "XAU", XAUT: "XAU", XAUT0: "XAU", PAXG: "XAU", XAUM: "XAU" };

export function commodityToken(chain: ChainKey, address: string) {
  // EVM addresses are case-free; Solana mints are not.
  const a = CHAINS[chain].kind === "evm" ? address.toLowerCase() : address;
  return COMMODITY_TOKENS.find((c) => c.chain === chain && c.address === a) ?? null;
}

/**
 * What kind of asset a catalog token is: a pinned commodity, a fund (kind "etf": ETFs, trusts, notes, closed-end funds), a stock, or
 * crypto. It decides how an asset is grouped and shown; what may be bought and within which limits never depends on it.
 */
export function assetKindOf(t: {
  chain: ChainKey;
  address: string;
  assetClass: "crypto" | "stock";
  stock: { provider?: string; ticker: string; fund?: FundInfo | null; listing?: { country: string | null } | null } | null;
}): AssetKind {
  if (commodityToken(t.chain, t.address)) return "commodity";
  if (t.assetClass === "stock" && t.stock) return fundOf(t) ? "etf" : "stock";
  return "crypto";
}

/** The smallest order one venue takes for a token, as data: where it comes from and when it was read. Other venues may take less. */
export const MinBuy = z.object({
  usd: z.number().positive(),
  /** The engine's id of the venue whose minimum it is (`venue` of a quote). */
  venue: z.string(),
  reason: z.string(),
  source: z.string(),
  measuredAt: z.string(),
});
export type MinBuy = z.infer<typeof MinBuy>;

/**
 * Venues that refuse small orders. Ondo on Solana: Jupiter's order venue answers "Ondo swaps have a minimum size of $1 USD" to an order
 * that names a wallet, while the same request without a wallet still shows a price at $0.30 and $0.50 (SLVon, CPERon, PPLTon, PALLon,
 * USOon, SGOVon, TLTon). An order quote under the minimum therefore proves nothing. Jupiter's pool routes have no minimum: USOon built
 * and simulated at $0.35 on 2026-12-22, while SLVon and TLTon had only routes at 30% and 91% impact.
 */
const MIN_BUYS: readonly (MinBuy & { provider: string; chain: ChainKey })[] = [
  {
    provider: "ondo",
    chain: "solana",
    usd: 1,
    venue: "jupiter-order",
    reason: "Jupiter's market makers take Ondo orders from $1; a pool route has no minimum",
    source: "GET api.jup.ag/swap/v2/order with a taker",
    measuredAt: "2026-12-22",
  },
];

/** The smallest buy a venue of this token takes, or null when none is known. */
export function minBuyOf(t: { chain: ChainKey; stock: { provider: string } | null }): MinBuy | null {
  const m = MIN_BUYS.find((x) => x.chain === t.chain && x.provider === t.stock?.provider);
  if (!m) return null;
  const { provider: _provider, chain: _chain, ...min } = m;
  return min;
}

/**
 * What buying at one assessed size costs, one way, %: the larger of half the quoted round trip and the venue's own price impact for
 * the buy. A DCA only buys, and the two legs of a thin market are not symmetric (measured 2026-12-17: Wormhole UNI on Solana at
 * $10k, buy 56.9% against half the round trip 30.8%), so the larger one is taken: never the kinder reading.
 */
export function buyCostPct(s: Pick<z.infer<typeof SizeAssessment>, "roundTripCostPct" | "buy">): number | null {
  const half = s.roundTripCostPct !== null ? Math.max(0, s.roundTripCostPct / 2) : null;
  const impact = s.buy?.priceImpactBps != null ? Math.max(0, s.buy.priceImpactBps / 100) : null;
  if (half === null && impact === null) return null;
  return Math.max(half ?? 0, impact ?? 0);
}

/**
 * A crypto token whose own name says it is a bridge's copy (Binance-Peg ETH, a Wormhole or Portal token, "Bridged USDC"). Only ever
 * marks a token as not native (one more risk, refused unless the owner allows bridged copies); a name without a marker proves
 * nothing, so issuance stays unknown. Bridges' naming read on 2026-12-18 from the tokens in the catalog and CoinGecko.
 */
export function bridgedByName(name: string): boolean {
  return /\b(binance[- ]peg(ged)?|wormhole|portal|bridged|axelar|multichain|allbridge|celer)\b/i.test(name);
}

/**
 * Bridged copies whose name doesn't say so ("ChainLink Token" on BNB Chain is Binance's peg of LINK), by address. Read on-chain on
 * 2026-12-21 for every ranked token of the catalog: BNB Chain contracts owned by one of the two accounts that own Binance's pegs of
 * ETH and SOL (0xf68a4b64162906eff0ff6ae34e2bb1cd42fef62d, 0xa6ca52ee6bc23329860c8943631d767b001ad2aa) or by the Wormhole token
 * bridge (0xb6f6d86a8f9879a9c87f643768d9efc38c1da6e7), and Solana mints whose mint authority is that bridge's
 * (BCD75RNBHrJJpW4dXVagL5mPjzRLnVZq4YirJdjEYMV7).
 *
 * Not listed on purpose: Binance's pegs of BTC (BTCB), ADA, XRP and DOT. The catalog had no CoinGecko match and no rank for them that
 * day, so they weren't read, and rule 1 already refuses them as not vouched for. BTCB's name ("Binance Pegged Bitcoin") marks it a
 * copy as well; the names of the other three don't, so whoever gives them a rank adds them here.
 */
const BRIDGED_COPIES: Partial<Record<ChainKey, ReadonlySet<string>>> = {
  bsc: new Set([
    // Binance-Peg
    "0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd", // LINK
    "0xfb6115445bff7b52feb98650c87f44907e58f802", // AAVE
    "0x0eb3a705fc54725037cc9e008bdede697f62f335", // ATOM
    "0xa2b726b1145a4773f68593cf171187d8ebe4d495", // INJ
    "0x52ce071bd9b1c4b00a0b92d298c512478cad67e8", // COMP
    "0x947950bcc74888a40ffa2593c5798f11fc9124c4", // SUSHI
    "0xa3f020a5c92e15be13caf0ee5c95cf79585eecc9", // ELF
    "0xb86abcb37c3a4b64f74f59301aff131a1becc787", // ZIL
    "0x8da443f84fea710266c8eb6bc34b71702d033ef2", // CTSI
    "0x715d400f88c167884bbcc41c5fea407ed4d2f8a0", // AXS
    "0x1ba8d3c4c219b124d351f603060663bd1bcd9bbf", // TORN
    "0xfe56d5892bdffc7bf58f2e84be1b2c32d21c308b", // KNC
    "0x13ab6739368a4e4abf24695bf52959224367391f", // YGG
    "0x3019bf2a2ef8040c242c9a4c5c4bd4c81678b2a1", // GMT
    // Wormhole
    "0xa697e272a73744b343528c3bc4702f2565b2f422", // Bonk
    "0xb3ed0a426155b79b898849803e3b36552f7ed507", // PENDLE
    "0x7324c7c0d95cebc73eea7e85cbaac0dbdf88a05b", // XCN
    "0xfebfa339e44c28e2aa9e62ea1027c9cb4e378605", // NPC
    "0x6e88056e8376ae7709496ba64d37fa2f8015ce3e", // DEXE
    "0x30117e4bc17d7b044194b76a38365c53b72f7d49", // GWEI
    "0x7427bd9542e64d1ac207a540cfce194b7390a07f", // XAN
    "0x75a5863a19af60ec0098d62ed8c34cc594fb470f", // MPLX
    "0x94162acc63812d53ac2bcf1f4aef65863273e63b", // Neiro
    "0x595deaad1eb5476ff1e649fdb7efc36f1e4679cc", // BSB
    "0x46f2564e0fa8248d15125e7e54173cfbdef91be7", // GRVT
  ]),
  solana: new Set([
    "9gaCDFUN1Kvz1YfocbcowtzZq8PCebdfgT5AmJz5yEVY", // TREE
  ]),
};

export function isBridgedCopy(t: { chain: ChainKey; address: string; name: string }): boolean {
  return bridgedByName(t.name) || (BRIDGED_COPIES[t.chain]?.has(CHAINS[t.chain].kind === "evm" ? t.address.toLowerCase() : t.address) ?? false);
}

/** Venues that are market makers quoting a firm price (RFQ), not pools: their depth isn't in any pool figure. */
export function isMarketMakerVenue(venue: string | null): boolean {
  return venue !== null && /jupiterz|jupiter-order|rfq|pmm|market.?maker/i.test(venue);
}

/**
 * The size a buy is measured at: rounded up to two significant digits, so a basket's buys that drift by cents share a measurement.
 */
export function ownSizeUsd(buyUsd: number): number {
  const step = 10 ** (Math.floor(Math.log10(buyUsd)) - 1);
  return Math.round(Math.ceil(buyUsd / step - 1e-9) * step * 100) / 100;
}

/**
 * Whether a covering size that doesn't fill, or costs too much, proves the buy fails too. A size well above the buy says nothing about
 * it ($1,000 of SPYon on BNB Chain lost 65% where $150 fitted the limit, 2026-12-21): then only a smaller size that already fails does.
 * Unproven, the buy is measured at its own size. Buys under $1 are never measured on their own.
 */
export function provesFailure(sizeUsd: number, buyUsd: number, smallerFails: boolean): boolean {
  return smallerFails || buyUsd < 1 || sizeUsd <= ownSizeUsd(buyUsd);
}

/**
 * The executable quote the rules read for one buy: the smallest assessed size that covers it (else the largest). When that size fails
 * without proving that the buy does and the next smaller size fails as well, that smaller one is the proof. `maxCostPct`: the rule's
 * limit; the buy is held to it with small change (softLimitPct), here and in every reader below that knows the buy.
 */
export function placementQuote(
  t: Tradability | null,
  buyUsd: number,
  maxCostPct: number = DEFAULT_PLACEMENT_RULES.maxOneWayCostPct,
): PlacementCandidate["quote"] {
  if (!t || t.sizes.length === 0) return null;
  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const covering = sizes.find((x) => x.usd >= buyUsd) ?? sizes.at(-1)!;
  const below = sizes.filter((x) => x.usd < buyUsd).at(-1);
  const limit = softLimitPct(maxCostPct, buyUsd);
  const s = below && sizeFails(covering, limit) && !provesFailure(covering.usd, buyUsd, false) && sizeFails(below, limit) ? below : covering;
  const costs = quotedBothWays(s) || NO_FILL_STATUSES.has(s.status);
  return {
    sizeUsd: s.usd,
    status: s.status,
    oneWayCostPct: costs ? buyCostPct(s) : null,
    venue: s.buy?.source ?? null,
    checkedAt: t.checkedAt,
    referenceDeviationPct: s.referenceDeviationPct,
  };
}

/** The quote's cost is this buy's: its size covers the buy, and either fits or is close enough to prove that the buy doesn't. */
export function quotesBuy(q: PlacementCandidate["quote"], buyUsd: number, maxCostPct: number): boolean {
  if (!q || q.sizeUsd < buyUsd) return false;
  const fits = !NO_FILL_STATUSES.has(q.status) && (q.oneWayCostPct === null || q.oneWayCostPct <= softLimitPct(maxCostPct, buyUsd));
  return fits || provesFailure(q.sizeUsd, buyUsd, false);
}

/** A measured size that doesn't fill, or fills over the cost limit. One that wasn't answered fails nothing. */
export function sizeFails(s: z.infer<typeof SizeAssessment>, maxCostPct: number): boolean {
  if (NO_FILL_STATUSES.has(s.status)) return true;
  const cost = quotedBothWays(s) ? buyCostPct(s) : null;
  return cost !== null && cost > maxCostPct;
}

// ---------- rules ----------

export const PlacementRules = z.object({
  /**
   * A trust floor, not a measure of depth: the token's pools against stablecoins and major coins together at least this deep, USD,
   * or a market maker quoting it, or a current share price that agrees with the quote (REFERENCE_BAND_PCT). Depth itself is proven by an executable quote at the buy's size (rule "liquidity").
   */
  minLiquidityUsd: z.number().min(0).max(100_000_000).default(50_000),
  /** Most a buy may lose to price impact and venue fees, one way, %; a small buy may pass it by small change (softLimitPct). */
  maxOneWayCostPct: z.number().min(0.05).max(10).default(1.5),
  /** Bridged or wrapped copies (XAUt0, Binance-Peg tokens) carry their bridge's risk: refused unless the owner allows them. */
  allowBridged: z.boolean().default(false),
  /** An assessment older than this doesn't count: quotes age. */
  maxQuoteAgeHours: z
    .number()
    .min(1)
    .max(24 * 30)
    .default(24),
});
export type PlacementRules = z.infer<typeof PlacementRules>;
/**
 * A thin pool is trusted when the price it quotes is within this of the share's current price, %, either way: the price is then told by
 * something nobody can move by trading in the pool. Measured on 2026-12-28 at $5: MUB, TSMx, LLYx and Vx, whose pools hold $246 to $24k,
 * quoted within it; ASMLx was 5.1% over (ADR 0034).
 */
export const REFERENCE_BAND_PCT = 3;
export const DEFAULT_PLACEMENT_RULES: PlacementRules = PlacementRules.parse({});

export const PlacementCheckCode = z.enum([
  "verified",
  "halted",
  "listing",
  "chain",
  "native",
  "assessed",
  "liquidity",
  "impact",
  "minimum",
  "network_fee",
  "funding",
]);
export type PlacementCheckCode = z.infer<typeof PlacementCheckCode>;

/** One rule for one option: passed, failed, or unknown (null: not enough data; the option can't be recommended until it is). */
export const PlacementCheck = z.object({ code: PlacementCheckCode, ok: z.boolean().nullable(), text: z.string() });
export type PlacementCheck = z.infer<typeof PlacementCheck>;

export interface PlacementCandidate {
  chain: ChainKey;
  address: string;
  symbol: string;
  issuer: string | null;
  kind: AssetKind;
  /** The address comes from the issuer's own list (or a pinned or CoinGecko-matched contract), not from a symbol. */
  verified: boolean;
  /** Issued on this chain by the issuer itself; false for a bridged or wrapped copy; null when not known (most crypto). */
  native: boolean | null;
  halted: boolean;
  /** Why the share's listing holds the token back (share-identity.ts, listingHold); null or missing when it doesn't. */
  listingHold?: string | null;
  chainEnabled: boolean;
  /** The deepest DEX pool, USD (DexScreener). Market makers' quotes (RFQ) are not in it. */
  liquidityUsd: number | null;
  /** All pools against stablecoins and major coins, USD; null when not read (then the deepest pool stands in). Meme pairs don't count. */
  poolsUsd?: number | null;
  /** The last executable quote at the size nearest above one buy (get_tradability); null when never assessed. */
  quote: {
    sizeUsd: number;
    status: string;
    oneWayCostPct: number | null;
    venue: string | null;
    checkedAt: string;
    /** The quoted price against the share's current price, %; null or missing without one (every coin). */
    referenceDeviationPct?: number | null;
  } | null;
  /** The smallest order of one of the token's venues (minBuyOf), while that venue is on here; null or missing: none applies. */
  minBuy?: MinBuy | null;
  /** Its issuer is one the owner picks and the engine never does (OWNER_PICKED_STOCK_PROVIDERS, ADR 0027): ranked, never recommended. */
  ownerPicked?: boolean;
}

export interface PlacementContext {
  /** One buy of this asset, USD: its weight times a typical batch. */
  buyUsd: number;
  /** The strategy's fee limit for one buy's network fees, %. */
  maxFeePct: number;
  now: string;
  rules: PlacementRules;
  /** One buy's network fees on each chain (the swap and its approval), USD; null when not readable now. */
  networkFeeUsd: Partial<Record<ChainKey, number | null>>;
  /** What bringing the money to each chain costs over time, % of what moves; 0 where it lands; null when nothing reaches it. */
  fundingPct: Partial<Record<ChainKey, number | null>>;
}

/** An option as the rules rank it. */
export const RankedPlacement = z.object({
  chain: ChainKey,
  address: z.string(),
  symbol: z.string(),
  issuer: z.string().nullable(),
  kind: AssetKind,
  liquidityUsd: z.number().nullable(),
  /** true: every rule passes; false: one fails; null: some can't be told yet. */
  eligible: z.boolean().nullable(),
  checks: z.array(PlacementCheck),
  /** Expected cost of one buy, % of it: impact and venue fees, network fees, moving the money there. Null parts are unknown. */
  costPct: z.object({ impact: z.number().nullable(), network: z.number().nullable(), funding: z.number().nullable(), total: z.number().nullable() }),
  recommended: z.boolean(),
  /** True: its issuer is one the engine never chooses (ADR 0027), so it is never recommended whatever it costs; the owner may still pick it. */
  ownerPicked: z.boolean().optional(),
});
export type RankedPlacement = z.infer<typeof RankedPlacement>;

/** best: the engine's choice; fine: passes every rule, costs more; fails: breaks a rule; unmeasured: can't be told yet, never a guess. */
export const PlacementState = z.enum(["best", "fine", "fails", "unmeasured"]);
export type PlacementState = z.infer<typeof PlacementState>;

/** The one fact that decides an option that fails or can't be told, as a code a client can word itself. */
export const PlacementWhyCode = z.enum([
  // fails
  "unverified",
  "halted",
  "foreign_listing",
  "chain_off",
  "bridged",
  "unreachable",
  "no_market",
  "no_sale_back",
  "too_large",
  "small_pools",
  "costly",
  "network_fee",
  "below_minimum",
  // can't be told yet
  "not_measured",
  "outdated",
  "market_closed",
  "no_share_price",
  "venue_down",
  "pools_unknown",
  "fee_unknown",
]);
export type PlacementWhyCode = z.infer<typeof PlacementWhyCode>;

/**
 * `usd`: too_large, the largest size that fills within the limit; network_fee, the smallest buy that fits the fee limit; below_minimum,
 * the smallest order the market takes; small_pools, the pools; costly and the rest, null. `pct`: costly, what the buy costs one way.
 */
export const PlacementWhy = z.object({ code: PlacementWhyCode, usd: z.number().nullable(), pct: z.number().nullable(), text: z.string() });
export type PlacementWhy = z.infer<typeof PlacementWhy>;

/** One line of the chain comparison: the ranking, and what the owner needs to see why (docs/ASSET_PLACEMENT.md, "The comparison"). */
/**
 * What keeps a token from being measured now, when it is more than its turn in the queue, and when it is tried next (null: not a set
 * time). budget: today's quotes are used up; cooldown: the venue failed too often; retry: it failed just now; buys: real buys go
 * first; queue_full: no place in the queue, the next look asks again.
 */
export const MeasureWait = z.object({ why: z.enum(["budget", "cooldown", "retry", "buys", "queue_full"]), until: z.string().nullable() });
export type MeasureWait = z.infer<typeof MeasureWait>;

export const PlacementOption = RankedPlacement.extend({
  state: PlacementState,
  /** Null for best and fine. */
  why: PlacementWhy.nullable(),
  /** false: a bridged or wrapped copy; null: not known (most crypto). */
  native: z.boolean().nullable(),
  /** The largest measured size, from this buy up, that costs at most COMFORT_COST_PCT; null when this buy doesn't, or isn't measured. */
  comfortableUsd: z.number().nullable(),
  /** Whether `comfortableUsd` is the largest size measured: it may go further. */
  comfortableAtMax: z.boolean(),
  checkedAt: z.string().nullable(),
  /** A tokenized stock: whether the US session was open when it was measured; null for anything else, or never measured. */
  session: z.enum(["open", "closed"]).nullable(),
  /**
   * A tokenized stock: this buy's price against the share price then, %. Context: it is not part of the cost or the ranking. Null
   * without a share price, or when the issuer doesn't say how many shares one token is.
   */
  premiumPct: z.number().nullable(),
  /** The smallest order of a venue it needs here; null when none is known, that venue is off, or a pool route was measured to fill it. */
  minBuy: MinBuy.nullable(),
  /** Missing from its issuer's list for two whole reads (StockInfo.unlistedSince). A notice, not a rule. */
  unlisted: z.boolean().default(false),
  /** A venue that is off here and pays more for this buy (`gainPct`, null when nothing here quotes it at all). */
  betterVenue: z.object({ venue: z.string(), gainPct: z.number().nullable() }).nullable(),
  /** Waits for a measurement, and its place in the queue (1 is next). */
  queued: z.boolean(),
  position: z.number().int().nullable(),
  wait: MeasureWait.nullable().default(null),
});
export type PlacementOption = z.infer<typeof PlacementOption>;

const pct = (n: number) => `${n.toFixed(n < 1 ? 2 : 1)}%`;
const usd = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `$${Math.round(n / 1_000)}k` : `$${n.toFixed(2)}`);
const round = (n: number) => Math.round(n * 1_000) / 1_000;
/** MARKET_CLOSED → "Market closed": a status as words. */
const statusWords = (status: string) => {
  const words = status.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Why a quoted stock is not recommended. */
const NO_SHARE_TEXT: Record<string, string> = {
  MARKET_CLOSED: "measured while the market is closed",
  REFERENCE_PRICE_UNAVAILABLE: "with no current share price",
};

/**
 * The trust floor under a quote that fills (`q`, null when there is none to go by): deep pools, a market maker, or, for a pool below the
 * floor, a price from outside it that agrees: the share's own (REFERENCE_BAND_PCT). `unknown`: the pools were never read.
 */
function trustOf(c: PlacementCandidate, q: PlacementCandidate["quote"], minPoolsUsd: number): { trusted: boolean; floorText: string; unknown: boolean } {
  const pools = c.poolsUsd ?? c.liquidityUsd;
  const unknown = pools === null;
  if (q && isMarketMakerVenue(q.venue)) return { trusted: true, floorText: "a market maker quotes it", unknown };
  const floorText = pools !== null ? `pools ${usd(pools)}` : "pools not known";
  if (pools !== null && pools >= minPoolsUsd) return { trusted: true, floorText, unknown };
  const off = q?.referenceDeviationPct ?? null;
  const priced = off !== null && Math.abs(off) <= REFERENCE_BAND_PCT;
  return { trusted: priced, floorText: priced ? `${floorText}, at the share price` : floorText, unknown };
}

function checksOf(c: PlacementCandidate, ctx: PlacementContext): { checks: PlacementCheck[]; cost: RankedPlacement["costPct"] } {
  const r = ctx.rules;
  const maxCostPct = softLimitPct(r.maxOneWayCostPct, ctx.buyUsd);
  const checks: PlacementCheck[] = [];
  checks.push(
    c.verified
      ? { code: "verified", ok: true, text: c.issuer ? `On ${c.issuer}'s own list` : "A verified contract" }
      : { code: "verified", ok: false, text: "Not on the issuer's list: a look-alike can carry any symbol" },
  );
  checks.push(c.halted ? { code: "halted", ok: false, text: "The issuer halted trading" } : { code: "halted", ok: true, text: "Trading" });
  // Only said when it holds: a coin or a US share has no line about it.
  if (c.listingHold) checks.push({ code: "listing", ok: false, text: c.listingHold });
  checks.push(c.chainEnabled ? { code: "chain", ok: true, text: "Chain enabled" } : { code: "chain", ok: false, text: "The chain is off on this server" });
  checks.push(
    c.native === false
      ? { code: "native", ok: r.allowBridged, text: r.allowBridged ? "A bridged copy (allowed)" : "A bridged or wrapped copy: its bridge is one more risk" }
      : { code: "native", ok: true, text: c.native ? "Issued on this chain" : "Issuance not known" },
  );

  // The quote: what a buy at this size actually gets.
  const q = c.quote;
  const fresh = q !== null && Date.parse(ctx.now) - Date.parse(q.checkedAt) <= r.maxQuoteAgeHours * 3_600_000;
  const tradable = q !== null && (q.status === "TRADABLE" || q.status === "TRADABLE_WITH_LIMITS");
  // Quoted, without a current share price: what it costs is said, and it is not recommended.
  const noShare = q !== null && NO_SHARE_PRICE_STATUSES.has(q.status) && q.oneWayCostPct !== null;
  // Too much at a size above one buy: the buy itself is not measured, which is not a failure.
  const above = q !== null && !provesFailure(q.sizeUsd, ctx.buyUsd, false);
  if (!q) checks.push({ code: "assessed", ok: null, text: "Not assessed yet" });
  else if (!fresh) checks.push({ code: "assessed", ok: null, text: "The assessment is old" });
  else if (noShare) checks.push({ code: "assessed", ok: null, text: `Quoted at ${usd(q.sizeUsd)}, ${NO_SHARE_TEXT[q.status]}` });
  else if (!tradable)
    checks.push({ code: "assessed", ok: NO_FILL_STATUSES.has(q.status) && !above ? false : null, text: `${statusWords(q.status)} at ${usd(q.sizeUsd)}` });
  else checks.push({ code: "assessed", ok: true, text: `Quoted at ${usd(q.sizeUsd)}${q.sizeUsd < ctx.buyUsd ? " (below one buy)" : ""}` });

  // Liquidity: proven by a quote at the buy's size (any venue: pools, proprietary AMMs, market makers), with a trust floor on top.
  // Pool size never proves depth on its own: concentrated liquidity and market makers fill far more than pools suggest, and a big
  // pool against a meme coin fills nothing (measured 2026-12-17, docs/ASSET_PLACEMENT.md).
  const { trusted, floorText, unknown } = trustOf(c, tradable && fresh ? q : null, r.minLiquidityUsd);
  if (!q || !fresh) checks.push({ code: "liquidity", ok: null, text: "Liquidity not measured yet" });
  else if (!tradable)
    checks.push(
      NO_FILL_STATUSES.has(q.status) && above
        ? { code: "liquidity", ok: null, text: `No fill at ${usd(q.sizeUsd)}; not measured at ${usd(ctx.buyUsd)} yet` }
        : NO_FILL_STATUSES.has(q.status)
          ? { code: "liquidity", ok: false, text: `No fill at ${usd(q.sizeUsd)}` }
          : noShare
            ? { code: "liquidity", ok: null, text: `Fills ${usd(q.sizeUsd)}, ${NO_SHARE_TEXT[q.status]}` }
            : { code: "liquidity", ok: null, text: `Not measured at ${usd(q.sizeUsd)}: ${statusWords(q.status).toLowerCase()}` },
    );
  else if (q.sizeUsd < ctx.buyUsd) checks.push({ code: "liquidity", ok: null, text: `Quoted only up to ${usd(q.sizeUsd)}, below one buy` });
  else if (!trusted)
    checks.push({
      code: "liquidity",
      ok: unknown ? null : false,
      text: `Fills ${usd(q.sizeUsd)}, but ${floorText}: under the ${usd(r.minLiquidityUsd)} floor`,
    });
  else checks.push({ code: "liquidity", ok: true, text: `Fills ${usd(q.sizeUsd)}; ${floorText}` });

  const quoted = (tradable || noShare) && fresh ? q.oneWayCostPct : null;
  // Another size's cost is no price for this buy: it can fail the buy, never stand for what it costs.
  const sized = quotesBuy(q, ctx.buyUsd, r.maxOneWayCostPct);
  const impact = sized ? quoted : null;
  const at = sized || !q ? "" : ` at ${usd(q.sizeUsd)}`;
  if (quoted === null) checks.push({ code: "impact", ok: null, text: "Price impact not known" });
  else
    checks.push(
      quoted <= maxCostPct
        ? { code: "impact", ok: sized ? true : null, text: `Impact and venue fees ${pct(quoted)}${at}` }
        : {
            code: "impact",
            ok: above ? null : false,
            text: `Impact and venue fees ${pct(quoted)}${at}, over ${pct(maxCostPct)}`,
          },
    );

  // A venue's minimum holds a buy back only when nothing else fills it: that venue is the one that filled the covering size (it is
  // taken only where the pool route has none or costs too much), or a size under the minimum was tried and found no route.
  if (c.minBuy && ctx.buyUsd < c.minBuy.usd && fresh) {
    const byVenue = tradable && q.venue === c.minBuy.venue && sized && (quoted === null || quoted <= maxCostPct);
    const tooSmall = NO_FILL_STATUSES.has(q.status) && q.sizeUsd < c.minBuy.usd;
    if (byVenue || tooSmall) checks.push({ code: "minimum", ok: false, text: `${c.minBuy.reason}, and none fits ${usd(ctx.buyUsd)} within the cost limit` });
  }

  const fee = ctx.networkFeeUsd[c.chain];
  const network = fee === undefined || fee === null ? null : (100 * fee) / ctx.buyUsd;
  if (network === null) checks.push({ code: "network_fee", ok: null, text: "Network fee not readable now" });
  else if (network <= ctx.maxFeePct) checks.push({ code: "network_fee", ok: true, text: `Network fee ${pct(network)} of a buy` });
  else
    checks.push({
      code: "network_fee",
      ok: false,
      text: `Network fee ${pct(network)} of a ${usd(ctx.buyUsd)} buy; buys from ${usd(((fee ?? 0) * 100) / ctx.maxFeePct)} fit the ${pct(ctx.maxFeePct)} limit`,
    });

  const funding = ctx.fundingPct[c.chain];
  if (funding === undefined || funding === null) checks.push({ code: "funding", ok: false, text: "No route brings the money to this chain" });
  else checks.push({ code: "funding", ok: true, text: funding === 0 ? "The money is already there" : `Moving the money there ${pct(funding)}` });

  const parts = [impact, network, funding ?? null];
  const total = parts.every((p) => p !== null) ? round(parts.reduce<number>((s, p) => s + (p ?? 0), 0)) : null;
  return {
    checks,
    cost: { impact: impact === null ? null : round(impact), network: network === null ? null : round(network), funding: funding ?? null, total },
  };
}

/**
 * Ranks every token of one asset: options that pass every rule first, cheapest first (ties: the deeper pool, then issued on the
 * chain); then options whose data is incomplete; then those that fail a rule. Only an option that passes every rule is
 * recommended: a cheap option that breaks a rule is never chosen for its price. Nor is one of an issuer the owner picks by name
 * (`ownerPicked`, ADR 0027): it is ranked behind the passing options the engine may choose, and never recommended.
 */
export function rankPlacements(candidates: PlacementCandidate[], ctx: PlacementContext): RankedPlacement[] {
  const options = candidates.map((c) => {
    const { checks, cost } = checksOf(c, ctx);
    const eligible = checks.some((x) => x.ok === false) ? false : checks.some((x) => x.ok === null) ? null : true;
    return {
      chain: c.chain,
      address: c.address,
      symbol: c.symbol,
      issuer: c.issuer,
      kind: c.kind,
      liquidityUsd: c.liquidityUsd,
      eligible,
      checks,
      costPct: cost,
      recommended: false,
      native: c.native,
      ...(c.ownerPicked ? { ownerPicked: true } : {}),
    };
  });
  const tier = (o: (typeof options)[number]) => (o.eligible === true ? (o.ownerPicked ? 1 : 0) : o.eligible === null ? 2 : 3);
  options.sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (a.costPct.total ?? Number.POSITIVE_INFINITY) - (b.costPct.total ?? Number.POSITIVE_INFINITY) ||
      (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0) ||
      Number(b.native === true) - Number(a.native === true),
  );
  const first = options[0];
  if (first && first.eligible === true && !first.ownerPicked) first.recommended = true;
  return options.map(({ native: _native, ...o }) => o);
}

/** Why the recommendation, in one line; or why there is none. */
export function placementReason(options: RankedPlacement[]): string {
  const best = options.find((o) => o.recommended);
  if (best) {
    const c = best.costPct;
    const where = `${best.symbol}${best.issuer ? ` (${best.issuer})` : ""} on ${best.chain}`;
    return `${where}: about ${pct(c.total ?? 0)} per buy (impact ${pct(c.impact ?? 0)}, network ${pct(c.network ?? 0)}, moving money ${pct(c.funding ?? 0)}), and it passes every rule`;
  }
  const untold = options.filter((o) => o.eligible === null);
  const noShare = Object.values(NO_SHARE_TEXT).find((why) => untold.every((o) => o.checks.some((c) => c.code === "assessed" && c.text.endsWith(why))));
  if (untold.length > 0 && noShare) return `None can be recommended now: ${noShare}`;
  if (untold.length > 0) return "None can be recommended yet: assess the options marked unknown (get_tradability)";
  const picked = options.find((o) => o.eligible === true);
  if (picked)
    return `Only ${picked.symbol}${picked.issuer ? ` (${picked.issuer})` : ""} passes every rule, and the engine never chooses that issuer: picking it is the owner's decision`;
  return options.length ? "No option passes every rule at this buy size" : "No token of this asset is in the catalog";
}

/**
 * What moving money from where it lands to `toChain` costs over time, % of what moves: one move once the owed share reaches the
 * route's minimum transfer (or one buy, if bigger). 0 on the same chain; null when no route reaches it within `maxFeePct`.
 */
export function fundingPctOf(routes: LaneRoute[], from: LaneAsset, toChain: ChainKey, buyUsd: number, maxFeePct: number, coin?: StableCoin): number | null {
  if (from.chain === toChain) return 0;
  const paths = lanePaths(routes, from, toChain, coin);
  let best: number | null = null;
  for (const p of paths) {
    const min = minTransferUsd(p, maxFeePct);
    if (min === null) continue;
    const amount = Math.max(min, buyUsd);
    const share = (100 * routeCostUsd(p, amount)) / amount;
    if (best === null || share < best) best = share;
  }
  return best === null ? null : round(best);
}

export const PlacementRequest = z
  .strictObject({
    /** A ticker (NVDA), a commodity (XAU, gold) or a crypto symbol; or chain and token for one token and its other deployments. */
    query: z.string().min(1).max(40).optional(),
    /** With `query`: what is meant when a coin and a share have the same letters (SUI). Without it such a query answers 409 `ambiguous`. */
    kind: AssetKind.optional(),
    chain: ChainKey.optional(),
    token: z.string().min(20).max(100).optional(),
    /** One buy of this asset, USD. */
    buyUsd: z.number().positive().max(1_000_000),
    /** Where the strategy's money lands; without it moving money is not counted. */
    deposit: z.strictObject({ chain: ChainKey, coin: z.enum(["USDT", "USDC"]) }).optional(),
    /** The strategy that buys it: its fee level, fee limit, vault and sends to a recipient are then counted, as at the buy itself. */
    strategyId: z.string().max(64).optional(),
    /** The strategy's fee limit, %. Default: the strategy's, else 2 (a new strategy's). */
    maxFeePct: z.number().min(0.1).max(50).optional(),
    rules: PlacementRules.partial().optional(),
  })
  .refine((r) => (r.query !== undefined) !== (r.chain !== undefined && r.token !== undefined), { message: "Give either query, or chain and token" })
  .describe("Where to buy an asset: every issuer's token on every chain, checked against the placement rules and ranked by cost. Read-only.");
export type PlacementRequest = z.infer<typeof PlacementRequest>;

/** One thing an ambiguous symbol may mean (`candidates` of the 409 answer): ask again with its kind, or its chain and token. */
export const PlacementMatch = z.object({
  kind: AssetKind,
  symbol: z.string(),
  name: z.string().nullable(),
  chain: ChainKey.optional(),
  token: z.string().optional(),
});
export type PlacementMatch = z.infer<typeof PlacementMatch>;

export const Placement = z.object({
  kind: AssetKind,
  underlying: z.string().nullable(),
  name: z.string().nullable(),
  buyUsd: z.number(),
  rules: PlacementRules,
  options: z.array(PlacementOption),
  reason: z.string(),
  notes: z.array(z.string()),
  /** The stock's market now (US regular session); null for crypto and commodities. */
  session: z.enum(["open", "closed"]).nullable(),
});
export type Placement = z.infer<typeof Placement>;
