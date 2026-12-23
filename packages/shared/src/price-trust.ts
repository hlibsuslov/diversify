import type { PriceStatus, PriceWitness, Token, TokenMarket } from "./api.ts";
import { quotedBothWays, type Tradability } from "./tradability.ts";

/**
 * Which DEX price of a token may be believed (docs/adr/0017-trusted-prices.md). Pure: the server gathers the pools and what independent
 * sources say, this decides, and `TokenMarket.priceUsd` only ever holds a price that passed.
 *
 * A pool can't vouch for itself. TSLAB on 2026-12-23: a pool of 0.0000006 TSLAB against 29,999 tokens of an unknown coin "DDD" read
 * $2,725,687 a share with "$29,973 of liquidity", and it was the only pair DexScreener's batch answer gave, beside $2M of honest pools.
 * Nor can one outside source: CoinGecko's price of GALA is that of another contract than its old Wormhole copy on Solana. So a price
 * counts when a pool and an independent source agree; the two contradicting each other is no price at all.
 */

const HOUR_MS = 3_600_000;

/**
 * Prices this close are the same price. Measured on 3,531 tokens on 2026-12-23 (docs/research/2026-12-23-price-sources.md): of the pools
 * with $10k on their thinner side against a stablecoin or a major coin 98% were within 13% of DefiLlama's price, not one was between 20%
 * and 25% off, and those further off were wrong by any reading. DefiLlama and CoinGecko were at most 14% apart (749 tokens).
 */
export const SAME_PRICE_RATIO = 1.25;
/**
 * An older price of the source may be further off without being wrong: three standard deviations of an hour's move, growing with the root
 * of time. A share moves about 4% a day, a coin 16%. Nothing is ever compared with the token's own past price, so a crash or a rally that
 * every source sees passes at once.
 */
const DRIFT_PER_ROOT_HOUR = { share: 0.025, coin: 0.1 } as const;
/** However old the source: twice or half the price is not the same price. */
const MAX_LOG_DIFFERENCE = Math.log(2);
/** Older than this a source says nothing. A share's price may be from before a long weekend. */
const WITNESS_MAX_AGE_MS = { share: 5 * 24 * HOUR_MS, coin: 24 * HOUR_MS } as const;

/**
 * What the thinner side of a pool must hold for its price to count when no other source prices the token: with $1,000 there, 95% were
 * within 14% of the other sources; with $100 to $1,000 every fourth was not (the same measurement).
 */
export const MIN_POOL_SIDE_USD = 1_000;
/** Pools that hold less than this together contradict nobody: their last trade may be months old. */
const MIN_CONTRADICTING_USD = 100;

/**
 * DefiLlama alone doesn't overrule a market with this much on the thinner sides of its pools that traded more than that in a day, all at one
 * price: OPENAI on Solana (2026-12-23) had $210k there and $385k of trades at $1,853, and DefiLlama said $1,229.
 */
const MIN_MARKET_USD = 10_000;
const ONE_PRICE_SHARE = 0.9;

/** A pool as the token's price sees it: which side of the pair the token was on no longer matters. */
export interface PoolPrice {
  id: string | null;
  url: string | null;
  priceUsd: number;
  /** What the pool holds of the token (whole tokens), and what the other side is worth. Null: the provider didn't say. */
  tokenAmount: number | null;
  otherUsd: number | null;
  /** The provider's own liquidity figure: it values the token at the pool's price, so a false price makes it false too. */
  claimedUsd: number | null;
  /** The other side is a stablecoin of the chain or a major coin, by address. */
  trusted: boolean;
  volume24hUsd: number | null;
}

/** An independent source's price of one token, as the source gives it and in the other unit it may mean (see `witnessesOf`). */
export interface Witness {
  source: PriceWitness;
  priceUsd: number;
  /** The unit is not certain: the same price per token if it was per share. */
  orUsd?: number;
  /** When the source measured it, ms. */
  at: number;
}

export interface PriceVerdict<P extends PoolPrice = PoolPrice> {
  status: PriceStatus;
  /** Null unless the status is `confirmed` or `pool_only`. */
  priceUsd: number | null;
  /** The sources that agree. */
  by: PriceWitness[];
  /** What the pools said, when it is not believed. */
  seenUsd: number | null;
  /** The deepest pool at the price: volume, change and link are read from it. */
  pool: P | null;
}

export const accepted = (s: PriceStatus): boolean => s === "confirmed" || s === "pool_only";

/** The sources, the most telling first: the issuer's share, the asset by its contract, then what is itself worked out from pools. */
const SOURCES: readonly PriceWitness[] = ["share", "coingecko", "defillama", "executable"];

const isShare = (t: Pick<Token, "assetClass">): boolean => t.assetClass === "stock";
const difference = (a: number, b: number) => Math.abs(Math.log(a / b));

function agreesWith(priceUsd: number, w: Witness, share: boolean, now: number): boolean {
  const hours = Math.max(0, now - w.at) / HOUR_MS;
  const allowed = Math.min(MAX_LOG_DIFFERENCE, Math.log(SAME_PRICE_RATIO) + DRIFT_PER_ROOT_HOUR[share ? "share" : "coin"] * Math.sqrt(hours));
  return [w.priceUsd, w.orUsd].some((p) => p !== undefined && difference(priceUsd, p) <= allowed);
}

/** The sources recent enough to say something about the price now. */
export function liveWitnesses(witnesses: readonly Witness[], share: boolean, now: number): Witness[] {
  return witnesses.filter((w) => w.priceUsd > 0 && Number.isFinite(w.priceUsd) && now - w.at <= WITNESS_MAX_AGE_MS[share ? "share" : "coin"]);
}

/** Which of the sources call this the token's price. */
export function agreeing(priceUsd: number, witnesses: readonly Witness[], share: boolean, now: number): PriceWitness[] {
  return liveWitnesses(witnesses, share, now)
    .filter((w) => agreesWith(priceUsd, w, share, now))
    .map((w) => w.source);
}

/** The value of a pool's thinner side at its own price. Null sides (the provider gave only the total) count as halves. */
function thinnerSideUsd(p: PoolPrice): number {
  if (p.tokenAmount === null || p.otherUsd === null) return (p.claimedUsd ?? 0) / 2;
  return Math.min(p.tokenAmount * p.priceUsd, p.otherUsd);
}

/**
 * What a pool holds at a believed price, never above what the provider claims. An unknown coin on the other side is worth nothing
 * provable, so such a pool counts twice its token side.
 */
export function poolWorthUsd(p: PoolPrice, priceUsd: number): number {
  const claimed = p.claimedUsd ?? 0;
  if (p.tokenAmount === null || p.otherUsd === null) return p.trusted ? claimed : 0;
  const token = p.tokenAmount * priceUsd;
  return Math.min(claimed, p.trusted ? token + p.otherUsd : 2 * token);
}

/** The price in the middle of the money: half of the pools' depth is at it or below. No single pool under half of the depth moves it. */
function middlePrice(pools: readonly PoolPrice[]): number {
  const sorted = [...pools].sort((a, b) => a.priceUsd - b.priceUsd);
  const half = sorted.reduce((n, p) => n + thinnerSideUsd(p), 0) / 2;
  let sum = 0;
  for (const p of sorted) {
    sum += thinnerSideUsd(p);
    if (sum >= half) return p.priceUsd;
  }
  return sorted.at(-1)!.priceUsd;
}

/** The pools are a market of their own: real money, all but a tenth of it at one price, turned over within the day. */
function isMarket(pools: readonly PoolPrice[]): boolean {
  if (pools.length === 0) return false;
  const middle = middlePrice(pools);
  const at = pools.filter((p) => difference(p.priceUsd, middle) <= Math.log(SAME_PRICE_RATIO));
  const sum = (list: readonly PoolPrice[], of: (p: PoolPrice) => number) => list.reduce((n, p) => n + of(p), 0);
  const depth = sum(at, thinnerSideUsd);
  return depth >= MIN_MARKET_USD && depth >= ONE_PRICE_SHARE * sum(pools, thinnerSideUsd) && sum(at, (p) => p.volume24hUsd ?? 0) >= depth;
}

/**
 * The token's price from its pools and the independent sources.
 * - `confirmed`: a source agrees with a pool. The pools it agrees with set the price, those against known coins first, whatever the
 *   others claim to hold (MUB on 2026-12-23: the deepest USDT pool, $64k traded that day, was nine times off).
 * - `pool_only`: no source prices the token, but pools against known coins with real money on both sides do; or DefiLlama alone
 *   contradicts such pools while they are a busy market.
 * - `conflict`: such pools and the sources contradict each other. Which is right can't be told, so neither is taken.
 * - `unproven`: only pools against unknown coins, or next to empty ones.
 */
export function judgePrice<P extends PoolPrice>(pools: readonly P[], witnesses: readonly Witness[], opts: { share: boolean; now: number }): PriceVerdict<P> {
  const { share, now } = opts;
  const usable = pools.filter((p) => p.priceUsd > 0 && Number.isFinite(p.priceUsd));
  // Quotes come out of the same pools, a false one included: they speak only where nobody else does.
  const heard = liveWitnesses(witnesses, share, now);
  const outside = heard.filter((w) => w.source !== "executable");
  const live = outside.length > 0 ? outside : heard;
  const verdict = (status: PriceStatus, from: readonly P[]): PriceVerdict<P> => {
    const priceUsd = middlePrice(from);
    const near = from.filter((p) => difference(p.priceUsd, priceUsd) <= Math.log(SAME_PRICE_RATIO));
    const deepest = near.reduce((a, b) => {
      const [x, y] = [poolWorthUsd(a, priceUsd), poolWorthUsd(b, priceUsd)];
      return y > x || (y === x && (b.volume24hUsd ?? -1) > (a.volume24hUsd ?? -1)) ? b : a;
    });
    return { status, priceUsd, by: agreeing(priceUsd, heard, share, now), seenUsd: null, pool: deepest };
  };
  const refused = (status: PriceStatus, seen: readonly P[]): PriceVerdict<P> => ({
    status,
    priceUsd: null,
    by: [],
    seenUsd: seen.length > 0 ? middlePrice(seen) : null,
    pool: null,
  });

  const known = usable.filter((p) => p.trusted);
  if (live.length > 0) {
    // One source at a time, the best first: where two contradict each other, pools each of them agrees with are not one price.
    for (const list of [known, usable])
      for (const w of [...live].sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source))) {
        const agreed = list.filter((p) => agreesWith(p.priceUsd, w, share, now));
        if (agreed.length > 0) return verdict("confirmed", agreed);
      }
    if (outside.every((w) => w.source === "defillama") && isMarket(known)) return verdict("pool_only", known);
    if (outside.length > 0) {
      const contradicting = known.reduce((n, p) => n + thinnerSideUsd(p), 0);
      return contradicting >= MIN_CONTRADICTING_USD ? refused("conflict", known) : refused("unproven", usable);
    }
  }
  const deep = known.filter((p) => thinnerSideUsd(p) >= MIN_POOL_SIDE_USD);
  return deep.length > 0 ? verdict("pool_only", deep) : refused("unproven", usable);
}

// ---------- the sources ----------

/**
 * How many shares one token counts as, by the rule the engine's premium check uses (TokenCatalog.stockReference): EVM
 * xStocks fold the multiplier into balances (1), Ondo on EVM has no source for it (1), Solana tokens and bStocks keep raw
 * balances (the multiplier; ADR 0010), and a bStock without one is unknown.
 */
export function sharesPerToken(token: Pick<Token, "chain" | "stock">): number | null {
  const s = token.stock;
  if (!s) return null;
  if (s.provider === "bstocks") return s.multiplier;
  return token.chain === "solana" ? (s.multiplier ?? 1) : 1;
}

/** The same, only where it was read: a guess of one share would make a split look like a false price (NFLXx is ten shares). */
export function knownSharesPerToken(token: Pick<Token, "chain" | "stock">): number | null {
  const s = token.stock;
  if (!s) return null;
  if (s.provider === "xstocks" && token.chain !== "solana") return 1;
  return s.multiplier !== null && s.multiplier > 0 ? s.multiplier : null;
}

/** What two-way executable quotes at the smallest size say one token is worth: the middle of buying and selling back. */
export function executablePrices(
  t: Tradability | null,
  decimals: number,
): { buyUsd: number; sellUsd: number | null; sizeUsd: number; roundTripCostPct: number | null; at: number } | null {
  const s = [...(t?.sizes ?? [])].sort((a, b) => a.usd - b.usd).find((x) => x.buy?.executable && Number(x.buy.amountOut ?? 0) > 0 && x.usd > 0);
  if (!t || !s?.buy) return null;
  const tokens = Number(s.buy.amountOut) / 10 ** decimals;
  const back = s.sell?.executable && Number(s.amountIn) > 0 ? (Number(s.sell.amountOut ?? 0) / Number(s.amountIn)) * s.usd : 0;
  return {
    buyUsd: s.usd / tokens,
    sellUsd: quotedBothWays(s) && back > 0 ? back / tokens : null,
    sizeUsd: s.usd,
    roundTripCostPct: s.roundTripCostPct,
    at: Date.parse(s.checkedAt ?? t.checkedAt),
  };
}

/**
 * Everything independent of the token's DexScreener pairs that says what one token is worth, each in dollars per token as it is held
 * on chain:
 * - `share`: the share's price × the shares per token, only when that count was read;
 * - `coingecko`: the asset's price, for a contract CoinGecko lists as that very asset;
 * - `defillama`: the token's price on its chain. For a token of several shares it means now the token, now the share (EWYB and SNDKB on
 *   2026-12-23), so both readings are allowed;
 * - `executable`: quotes a buy and a sale could be sent with.
 */
export function witnessesOf(
  token: Pick<Token, "chain" | "assetClass" | "stock" | "quote" | "decimals">,
  more: { llama?: { priceUsd: number; at: number } | null; tradability?: Tradability | null } = {},
): Witness[] {
  const out: Witness[] = [];
  const share = isShare(token);
  const shares = share ? knownSharesPerToken(token) : 1;
  const add = (source: PriceWitness, priceUsd: number | null | undefined, at: number, orUsd?: number) => {
    if (priceUsd != null && priceUsd > 0 && Number.isFinite(at)) out.push({ source, priceUsd, at, ...(orUsd !== undefined ? { orUsd } : {}) });
  };
  const q = token.quote;
  if (share && shares !== null) {
    const quoted = q?.source === "xstocks" || q?.source === "pyth" ? { usd: q.priceUsd, at: Date.parse(q.asOf) } : null;
    const reference = { usd: token.stock?.referencePriceUsd ?? null, at: Date.parse(token.stock?.referenceAt ?? "") };
    const newest = [quoted, reference].filter((x) => x?.usd != null && Number.isFinite(x.at)).sort((a, b) => b!.at - a!.at)[0];
    if (newest) add("share", newest.usd! * shares, newest.at);
  }
  if (!share && q?.source === "coingecko") add("coingecko", q.priceUsd, Date.parse(q.asOf));
  const llama = [more.llama, q?.source === "defillama" && q.priceUsd !== null ? { priceUsd: q.priceUsd, at: Date.parse(q.asOf) } : null]
    .filter((x) => x != null)
    .sort((a, b) => b.at - a.at)[0];
  if (llama) add("defillama", llama.priceUsd, llama.at, shares !== null && difference(shares, 1) > 0.01 ? llama.priceUsd * shares : undefined);
  const quotes = executablePrices(more.tradability ?? null, token.decimals);
  if (quotes?.sellUsd != null) add("executable", Math.sqrt(quotes.buyUsd * quotes.sellUsd), quotes.at);
  return out;
}

/**
 * What one token is worth when no pool's price is believed, from the independent sources alone. Null when they contradict each other, when
 * real pools contradict them (`conflict`), and when the unit is unknown. `defillama` counts only while its unit is certain.
 */
export function independentPrice(
  token: Pick<Token, "chain" | "assetClass" | "stock" | "market">,
  witnesses: readonly Witness[],
  now: number,
  opts: { anyAge?: boolean } = {},
): { usd: number; source: PriceWitness; at: number } | null {
  if (token.market?.priceCheck?.status === "conflict") return null;
  const share = isShare(token);
  const unitKnown = !share || knownSharesPerToken(token) !== null || token.chain !== "solana";
  const usable = (opts.anyAge ? witnesses : liveWitnesses(witnesses, share, now)).filter(
    (w) => w.source !== "defillama" || (unitKnown && w.orUsd === undefined),
  );
  const best = SOURCES.flatMap((s) => usable.filter((w) => w.source === s))[0];
  if (!best || !usable.every((w) => w === best || agreesWith(best.priceUsd, w, share, now))) return null;
  return { usd: best.priceUsd, source: best.source, at: best.at };
}

/** Whether the token's own pools and the independent sources contradict each other now. */
export const inConflict = (m: Pick<TokenMarket, "priceCheck"> | null | undefined): boolean => m?.priceCheck?.status === "conflict";

// ---------- daily closes ----------

/**
 * A provider's daily closes, fit for a chart of the token as it is held (oldest first).
 * - A day that stands more than twice apart from both days around it, while those two agree, is dropped. A real move stays: the days after
 *   it are at the new price.
 * - A token of several shares may be priced as one share. `perToken`, a price believed now, says which the last day is; before it, each day
 *   is read the way that is closer to the day after, which also carries a chart over a split.
 */
export function cleanCloses<C extends { day: string; priceUsd: number }>(closes: readonly C[], shares: number | null, perToken: number | null): C[] {
  const sorted = [...closes].sort((a, b) => a.day.localeCompare(b.day));
  // Under two shares a day's move can't be told from the other unit.
  if (shares !== null && shares > 0 && perToken !== null && difference(shares, 1) >= MAX_LOG_DIFFERENCE) {
    let next = perToken;
    for (let i = sorted.length - 1; i >= 0; i--) {
      const c = sorted[i]!;
      const priceUsd = difference(c.priceUsd * shares, next) < difference(c.priceUsd, next) ? c.priceUsd * shares : c.priceUsd;
      sorted[i] = { ...c, priceUsd };
      // A day out of line is no measure for the one before it.
      if (difference(priceUsd, next) <= MAX_LOG_DIFFERENCE) next = priceUsd;
    }
  }
  return sorted.filter((c, i) => {
    const [before, after] = [sorted[i - 1]?.priceUsd, sorted[i + 1]?.priceUsd];
    if (before === undefined || after === undefined || difference(before, after) > Math.log(SAME_PRICE_RATIO)) return true;
    return difference(c.priceUsd, before) <= MAX_LOG_DIFFERENCE || difference(c.priceUsd, after) <= MAX_LOG_DIFFERENCE;
  });
}
