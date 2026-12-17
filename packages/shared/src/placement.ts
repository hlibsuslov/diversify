import { z } from "zod";
import { CHAINS, ChainKey } from "./chains.ts";
import { NO_FILL_STATUSES, type SizeAssessment, type Tradability } from "./tradability.ts";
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

/**
 * US-listed ETFs that issuers tokenize. Issuers don't mark them (xStocks' `underlying.type` is null for every asset, read
 * 2026-12-17), so the list is kept here; a ticker not in it reads as a stock, which only changes how it is grouped.
 */
export const ETF_TICKERS: ReadonlySet<string> = new Set([
  "SPY",
  "IVV",
  "VOO",
  "VTI",
  "QQQ",
  "QQQM",
  "DIA",
  "IWM",
  "RSP",
  "SPLG",
  "SCHD",
  "VYM",
  "VIG",
  "VGT",
  "VUG",
  "VTV",
  "XLK",
  "XLF",
  "XLE",
  "XLV",
  "XLY",
  "XLP",
  "XLI",
  "XLU",
  "XLB",
  "XLRE",
  "XLC",
  "SMH",
  "SOXX",
  "ARKK",
  "ARKF",
  "ARKG",
  "ARKW",
  "TQQQ",
  "SQQQ",
  "SPXL",
  "SOXL",
  "UVXY",
  "QYLD",
  "JEPI",
  "JEPQ",
  "EEM",
  "EFA",
  "VEA",
  "VWO",
  "EWZ",
  "EWJ",
  "FXI",
  "MCHI",
  "INDA",
  "KWEB",
  "GLD",
  "IAU",
  "SLV",
  "GDX",
  "GDXJ",
  "USO",
  "UNG",
  "DBC",
  "COPX",
  "URA",
  "TLT",
  "IEF",
  "SHY",
  "BIL",
  "SGOV",
  "AGG",
  "BND",
  "LQD",
  "HYG",
  "TIP",
  "VNQ",
  "IBIT",
  "FBTC",
  "GBTC",
  "ETHA",
  "FETH",
  "BITO",
  "MSTY",
]);

/**
 * Gold and other commodities as tokens, by the address their issuer publishes: never found by symbol (look-alikes abound).
 * `native: false` marks the issuer's own bridged copies (LayerZero OFT): listed by the issuer, still behind a bridge.
 * Sources (read 2026-12-17): Tether/USDT0 deployments https://docs.tenet.network/api/deployments (xaut0.native), Paxos
 * https://docs.paxos.com/guides/stablecoin/paxg/mainnet.md.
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
    native: false,
  },
];

/** Names an owner may type for a commodity's underlying. */
export const COMMODITY_ALIASES: Readonly<Record<string, string>> = { XAU: "XAU", GOLD: "XAU", XAUT: "XAU", XAUT0: "XAU", PAXG: "XAU" };

export function commodityToken(chain: ChainKey, address: string) {
  // EVM addresses are case-free; Solana mints are not.
  const a = CHAINS[chain].kind === "evm" ? address.toLowerCase() : address;
  return COMMODITY_TOKENS.find((c) => c.chain === chain && c.address === a) ?? null;
}

/** What kind of asset a catalog token is: a pinned commodity, an ETF by its ticker, a stock, or crypto. */
export function assetKindOf(t: { chain: ChainKey; address: string; assetClass: "crypto" | "stock"; stock: { ticker: string } | null }): AssetKind {
  if (commodityToken(t.chain, t.address)) return "commodity";
  if (t.assetClass === "stock" && t.stock) return ETF_TICKERS.has(t.stock.ticker.toUpperCase()) ? "etf" : "stock";
  return "crypto";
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
  return /\b(binance-peg|wormhole|portal|bridged|axelar|multichain|allbridge|celer)\b/i.test(name);
}

/** Venues that are market makers quoting a firm price (RFQ), not pools: their depth isn't in any pool figure. */
export function isMarketMakerVenue(venue: string | null): boolean {
  return venue !== null && /jupiterz|jupiter-order|rfq|pmm|market.?maker/i.test(venue);
}

/** The executable quote at the smallest assessed size that covers one buy (else the largest), as the rules read it. */
export function placementQuote(t: Tradability | null, buyUsd: number): PlacementCandidate["quote"] {
  if (!t || t.sizes.length === 0) return null;
  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const s = sizes.find((x) => x.usd >= buyUsd) ?? sizes[sizes.length - 1];
  if (!s) return null;
  return { sizeUsd: s.usd, status: s.status, oneWayCostPct: buyCostPct(s), venue: s.buy?.source ?? null, checkedAt: t.checkedAt };
}

// ---------- rules ----------

export const PlacementRules = z.object({
  /**
   * A trust floor, not a measure of depth: the token's pools against stablecoins and major coins together at least this deep, USD,
   * or a market maker quoting it. Depth itself is proven by an executable quote at the buy's size (rule "liquidity").
   */
  minLiquidityUsd: z.number().min(0).max(100_000_000).default(50_000),
  /** Most a buy may lose to price impact and venue fees, one way, %. */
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
export const DEFAULT_PLACEMENT_RULES: PlacementRules = PlacementRules.parse({});

export const PlacementCheckCode = z.enum(["verified", "halted", "chain", "native", "assessed", "liquidity", "impact", "network_fee", "funding"]);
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
  chainEnabled: boolean;
  /** The deepest DEX pool, USD (DexScreener). Market makers' quotes (RFQ) are not in it. */
  liquidityUsd: number | null;
  /** All pools against stablecoins and major coins, USD; null when not read (then the deepest pool stands in). Meme pairs don't count. */
  poolsUsd?: number | null;
  /** The last executable quote at the size nearest above one buy (get_tradability); null when never assessed. */
  quote: { sizeUsd: number; status: string; oneWayCostPct: number | null; venue: string | null; checkedAt: string } | null;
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

export const PlacementOption = z.object({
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

function checksOf(c: PlacementCandidate, ctx: PlacementContext): { checks: PlacementCheck[]; cost: PlacementOption["costPct"] } {
  const r = ctx.rules;
  const checks: PlacementCheck[] = [];
  checks.push(
    c.verified
      ? { code: "verified", ok: true, text: c.issuer ? `On ${c.issuer}'s own list` : "A verified contract" }
      : { code: "verified", ok: false, text: "Not on the issuer's list: a look-alike can carry any symbol" },
  );
  checks.push(c.halted ? { code: "halted", ok: false, text: "The issuer halted trading" } : { code: "halted", ok: true, text: "Trading" });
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
  if (!q) checks.push({ code: "assessed", ok: null, text: "Not assessed yet" });
  else if (!fresh) checks.push({ code: "assessed", ok: null, text: "The assessment is old" });
  else if (!tradable)
    checks.push({ code: "assessed", ok: NO_FILL_STATUSES.has(q.status) ? false : null, text: `${statusWords(q.status)} at ${usd(q.sizeUsd)}` });
  else checks.push({ code: "assessed", ok: true, text: `Quoted at ${usd(q.sizeUsd)}${q.sizeUsd < ctx.buyUsd ? " (below one buy)" : ""}` });

  // Liquidity: proven by a quote at the buy's size (any venue: pools, proprietary AMMs, market makers), with a trust floor on top.
  // Pool size never proves depth on its own: concentrated liquidity and market makers fill far more than pools suggest, and a big
  // pool against a meme coin fills nothing (measured 2026-12-17, docs/ASSET_PLACEMENT.md).
  const pools = c.poolsUsd ?? c.liquidityUsd;
  const marketMaker = tradable && fresh && isMarketMakerVenue(q.venue);
  const trusted = marketMaker || (pools !== null && pools >= r.minLiquidityUsd);
  const floorText = marketMaker ? "a market maker quotes it" : pools !== null ? `pools ${usd(pools)}` : "pools not known";
  if (!q || !fresh) checks.push({ code: "liquidity", ok: null, text: "Liquidity not measured yet" });
  else if (!tradable)
    checks.push(
      NO_FILL_STATUSES.has(q.status)
        ? { code: "liquidity", ok: false, text: `No fill at ${usd(q.sizeUsd)}` }
        : { code: "liquidity", ok: null, text: `Not measured at ${usd(q.sizeUsd)}: ${statusWords(q.status).toLowerCase()}` },
    );
  else if (q.sizeUsd < ctx.buyUsd) checks.push({ code: "liquidity", ok: null, text: `Quoted only up to ${usd(q.sizeUsd)}, below one buy` });
  else if (!trusted)
    checks.push({
      code: "liquidity",
      ok: pools === null ? null : false,
      text: `Fills ${usd(q.sizeUsd)}, but ${floorText}: under the ${usd(r.minLiquidityUsd)} floor`,
    });
  else checks.push({ code: "liquidity", ok: true, text: `Fills ${usd(q.sizeUsd)}; ${floorText}` });

  const impact = tradable && fresh ? q.oneWayCostPct : null;
  if (impact === null) checks.push({ code: "impact", ok: null, text: "Price impact not known" });
  else
    checks.push(
      impact <= r.maxOneWayCostPct
        ? { code: "impact", ok: true, text: `Impact and venue fees ${pct(impact)}` }
        : { code: "impact", ok: false, text: `Impact and venue fees ${pct(impact)}, over ${pct(r.maxOneWayCostPct)}` },
    );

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
 * recommended: a cheap option that breaks a rule is never chosen for its price.
 */
export function rankPlacements(candidates: PlacementCandidate[], ctx: PlacementContext): PlacementOption[] {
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
    };
  });
  const tier = (o: (typeof options)[number]) => (o.eligible === true ? 0 : o.eligible === null ? 1 : 2);
  options.sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (a.costPct.total ?? Number.POSITIVE_INFINITY) - (b.costPct.total ?? Number.POSITIVE_INFINITY) ||
      (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0) ||
      Number(b.native === true) - Number(a.native === true),
  );
  const first = options[0];
  if (first && first.eligible === true) first.recommended = true;
  return options.map(({ native: _native, ...o }) => o);
}

/** Why the recommendation, in one line; or why there is none. */
export function placementReason(options: PlacementOption[]): string {
  const best = options.find((o) => o.recommended);
  if (best) {
    const c = best.costPct;
    const where = `${best.symbol}${best.issuer ? ` (${best.issuer})` : ""} on ${best.chain}`;
    return `${where}: about ${pct(c.total ?? 0)} per buy (impact ${pct(c.impact ?? 0)}, network ${pct(c.network ?? 0)}, moving money ${pct(c.funding ?? 0)}), and it passes every rule`;
  }
  if (options.some((o) => o.eligible === null)) return "None can be recommended yet: assess the options marked unknown (get_tradability)";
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
    chain: ChainKey.optional(),
    token: z.string().min(20).max(100).optional(),
    /** One buy of this asset, USD. */
    buyUsd: z.number().positive().max(1_000_000),
    /** Where the strategy's money lands; without it moving money is not counted. */
    deposit: z.strictObject({ chain: ChainKey, coin: z.enum(["USDT", "USDC"]) }).optional(),
    /** The strategy's fee limit, %. Default 2 (a new strategy's). */
    maxFeePct: z.number().min(0.1).max(50).optional(),
    rules: PlacementRules.partial().optional(),
  })
  .refine((r) => (r.query !== undefined) !== (r.chain !== undefined && r.token !== undefined), { message: "Give either query, or chain and token" })
  .describe("Where to buy an asset: every issuer's token on every chain, checked against the placement rules and ranked by cost. Read-only.");
export type PlacementRequest = z.infer<typeof PlacementRequest>;

export const Placement = z.object({
  kind: AssetKind,
  underlying: z.string().nullable(),
  name: z.string().nullable(),
  buyUsd: z.number(),
  rules: PlacementRules,
  options: z.array(PlacementOption),
  reason: z.string(),
  notes: z.array(z.string()),
});
export type Placement = z.infer<typeof Placement>;
