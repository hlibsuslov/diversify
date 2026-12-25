import { z } from "zod";
import {
  accepted,
  CHAIN_STABLES,
  CHAINS,
  judgePrice,
  normalizeAsset,
  type ChainKey,
  type PoolPrice,
  poolWorthUsd,
  type PriceVerdict,
  SAME_PRICE_RATIO,
  type TokenMarket,
  type Witness,
} from "@diversify/shared";
import { STABLECOINS } from "../../chains/coins.ts";
import { chunk, cleanText, createPacer, getJson, httpsUrlOrNull, type ProviderOptions } from "./http.ts";
import type { TokenSeed } from "./tokenLists.ts";

/** A token found through search: like a list entry, but with market data and no decimals (DexScreener does not report them). */
export type DiscoveredToken = Omit<TokenSeed, "decimals"> & {
  /** Unknown until read from the chain. */
  decimals: number | null;
  market: TokenMarket;
};

export interface DexScreenerOptions extends ProviderOptions {
  /** Minimum gap between request starts, shared by all callers in the process. Default 250 ms (~240/min; the limit is 300/min). */
  minIntervalMs?: number;
  /**
   * The caller keeps to a budget of its own (the background refresh, market/service.ts) and doesn't take a slot of the shared pace: a
   * buy's price never waits behind it. The two together stay under the 300/min limit.
   */
  ownPace?: boolean;
}

export interface MarketDataOptions extends DexScreenerOptions {
  /**
   * Also read each found token's pools (one more request per token, same pacing) and fill `poolsUsd` and `poolCount`. Off by
   * default: the batch answer holds only one pair per token, so the sum needs the token's own pair list.
   */
  pools?: boolean;
  /** What independent sources say of a token now (shared price-trust.ts). Left out: nothing, so only deep pools against known coins count. */
  witnesses?: (address: string) => { share: boolean; witnesses: readonly Witness[] };
  /** Asks the independent sources about the tokens found, by the verdict so far; `witnesses` is read again after it. Must not throw. */
  ask?: (tokens: { address: string; verdict: PriceVerdict }[]) => Promise<void>;
  /** How many more tokens' own pool lists may be read because their pair is not believed; counted down here. Default: all of them. */
  lists?: { left: number };
  /** A token whose pair is not believed and whose own pools were not read (the budget, a failure): nothing is known of it now. */
  onUndecided?: (address: string) => void;
}

/** What a token's pools against stablecoins and majors add up to: the depth the placement rules' trust floor reads. */
export interface PoolDepth {
  poolsUsd: number;
  poolCount: number;
}

export interface SearchOptions extends DexScreenerOptions {
  /** Keep only tokens on this chain. */
  chain?: ChainKey;
  /** Maximum results, best liquidity first. Default 20. */
  limit?: number;
}

const BASE_URL = "https://api.dexscreener.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_INTERVAL_MS = 250;
/** DexScreener accepts up to 30 comma-separated addresses per request. */
export const BATCH_SIZE = 30;

const dexscreenerChain = (chain: ChainKey): string | undefined => CHAINS[chain].slugs?.dexscreener;
const CHAIN_BY_DEXSCREENER_ID: Record<string, ChainKey> = Object.fromEntries(
  (Object.keys(CHAINS) as ChainKey[]).flatMap((chain) => (CHAINS[chain].slugs?.dexscreener ? [[CHAINS[chain].slugs.dexscreener, chain]] : [])),
);

/**
 * Coins that count as the other side of a pool besides the chain's stablecoins: the wrapped native coin, BTC and ETH wrappers, and
 * the native coin itself (Uniswap v4 pools list it as the zero address). Checked against DexScreener's own answers on 2026-12-17
 * (token symbols for each address). A pool against anything else (meme coins above all) fills nothing and is left out.
 */
const MAJORS: Partial<Record<ChainKey, readonly string[]>> = {
  ethereum: [
    "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", // WETH
    "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", // WBTC
    "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", // cbBTC
    "0x0000000000000000000000000000000000000000", // ETH
  ],
  bsc: [
    "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", // WBNB
    "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c", // BTCB
    "0x2170ed0880ac9a755fd29b2688956bd959f933f8", // Binance-Peg ETH
    "0x0000000000000000000000000000000000000000", // BNB
  ],
  solana: [
    "So11111111111111111111111111111111111111112", // SOL (wrapped)
    "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
    "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (Wormhole)
    "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH (Wormhole)
  ],
};

const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const num = z.number().nullish();
const Pair = z.object({
  chainId: z.string(),
  url: z.string().nullish(),
  baseToken: z.object({ address: z.string(), name: z.string().nullish(), symbol: z.string().nullish() }),
  priceUsd: z.union([z.string(), z.number()]).nullish(),
  /** The base token's price in the quote token. */
  priceNative: z.union([z.string(), z.number()]).nullish(),
  pairAddress: z.string().nullish(),
  quoteToken: z.object({ address: z.string() }).nullish(),
  priceChange: z.object({ h24: num }).nullish(),
  volume: z.object({ h24: num }).nullish(),
  liquidity: z.object({ usd: num, base: num, quote: num }).nullish(),
  fdv: num,
  marketCap: num,
  pairCreatedAt: num,
  info: z.object({ imageUrl: z.string().nullish() }).nullish(),
});
type Pair = z.infer<typeof Pair>;

const PairArray = z.array(z.unknown());
const SearchResponse = z.object({ pairs: z.array(z.unknown()).nullish() });

const waitForSlot = createPacer();

function isValidAddress(chain: ChainKey, address: string): boolean {
  return chain === "solana" ? SOLANA_ADDRESS.test(address) : EVM_ADDRESS.test(address);
}

function finiteOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
}

function parsePairs(raw: readonly unknown[]): Pair[] {
  const pairs: Pair[] = [];
  for (const item of raw) {
    const parsed = Pair.safeParse(item);
    if (parsed.success) pairs.push(parsed.data);
  }
  return pairs;
}

/** The addresses (normalized) a pool may be paired with and still count: the chain's stablecoins and its majors. */
const countedSides = (() => {
  const cache = new Map<ChainKey, ReadonlySet<string>>();
  return (chain: ChainKey): ReadonlySet<string> => {
    let sides = cache.get(chain);
    if (!sides) {
      const all = [...CHAIN_STABLES[chain].map((s) => s.address), ...(STABLECOINS[chain] ?? []), ...(MAJORS[chain] ?? [])];
      sides = new Set(all.map((a) => normalizeAsset(chain, a)));
      cache.set(chain, sides);
    }
    return sides;
  };
})();

/** A pool of the token, with the pair it was read from. */
interface Pool extends PoolPrice {
  pair: Pair;
  /** The token is the pair's base: the pair's market cap and 24h change are the token's. */
  isBase: boolean;
}

/** A pair as a pool of `self`, whichever side of it the token is on; null when it is not one of its pools. */
function toPool(chain: ChainKey, self: string, pair: Pair): Pool | null {
  const base = normalizeAsset(chain, pair.baseToken.address);
  const quote = pair.quoteToken ? normalizeAsset(chain, pair.quoteToken.address) : null;
  const isBase = base === self;
  if (!isBase && quote !== self) return null;
  const baseUsd = finiteOrNull(pair.priceUsd) ?? 0;
  const native = finiteOrNull(pair.priceNative);
  const quoteUsd = native !== null && native > 0 ? baseUsd / native : null;
  const other = isBase ? quote : base;
  const [mine, theirs] = isBase ? [pair.liquidity?.base, pair.liquidity?.quote] : [pair.liquidity?.quote, pair.liquidity?.base];
  const theirUsd = isBase ? quoteUsd : baseUsd;
  const theirAmount = finiteOrNull(theirs);
  return {
    id: pair.pairAddress ? normalizeAsset(chain, pair.pairAddress) : null,
    url: httpsUrlOrNull(pair.url),
    priceUsd: isBase ? baseUsd : (quoteUsd ?? 0),
    tokenAmount: finiteOrNull(mine),
    otherUsd: theirAmount === null || theirUsd === null ? null : theirAmount * theirUsd,
    claimedUsd: finiteOrNull(pair.liquidity?.usd),
    trusted: other !== null && other !== self && countedSides(chain).has(other),
    volume24hUsd: finiteOrNull(pair.volume?.h24),
    pair,
    isBase,
  };
}

/** The token's pools in a pair list, each once. */
function poolsOf(chain: ChainKey, token: string, pairs: readonly Pair[]): Pool[] {
  const self = normalizeAsset(chain, token);
  const seen = new Set<string>();
  return pairs.flatMap((pair) => {
    const pool = pair.chainId === dexscreenerChain(chain) ? toPool(chain, self, pair) : null;
    if (!pool || (pool.id !== null && seen.has(pool.id))) return [];
    if (pool.id !== null) seen.add(pool.id);
    return [pool];
  });
}

function sumPools(pools: readonly Pool[], priceUsd: number | null): PoolDepth {
  let poolsUsd = 0;
  let poolCount = 0;
  for (const p of pools) {
    if (!p.trusted || p.claimedUsd === null || p.claimedUsd <= 0) continue;
    // A pool at another price is no place to buy at this one.
    if (priceUsd !== null && p.priceUsd > 0 && Math.abs(Math.log(p.priceUsd / priceUsd)) > Math.log(SAME_PRICE_RATIO)) continue;
    // Without a believed price the token's side may be valued at anything: the known coins alone count, twice.
    poolsUsd += priceUsd !== null || p.otherUsd === null ? poolWorthUsd(p, priceUsd ?? p.priceUsd) : Math.min(p.claimedUsd, 2 * p.otherUsd);
    poolCount++;
  }
  return { poolsUsd: Math.round(poolsUsd * 100) / 100, poolCount };
}

/**
 * The sum of a token's pools whose other side is a stablecoin of the chain or a major, and how many. Pools against anything else
 * are left out (NVDAon on BNB, 2026-12-17: $161k of pools, 98% against one meme coin, and it fills nothing), and so are pools away from
 * `priceUsd`, the token's believed price. What a pool holds is valued at that price, not at the pool's own. Pure: `raw` is DexScreener's
 * pair list of the token (token-pairs endpoint).
 */
export function poolDepth(chain: ChainKey, token: string, raw: readonly unknown[], priceUsd: number | null = null): PoolDepth {
  return sumPools(poolsOf(chain, token, parsePairs(raw)), priceUsd);
}

/** What is stored and shown of a verdict. A pool that is not believed gives no figure at all: its liquidity and volume are as false as its price. */
function toMarket(verdict: PriceVerdict<Pool>, now: Date): TokenMarket {
  const { pool, priceUsd } = verdict;
  const own = pool?.isBase ? pool.pair : null;
  const created = finiteOrNull(pool?.pair.pairCreatedAt);
  return {
    priceUsd,
    liquidityUsd: pool && priceUsd !== null && pool.claimedUsd !== null ? Math.round(poolWorthUsd(pool, priceUsd) * 100) / 100 : null,
    volume24hUsd: pool?.volume24hUsd ?? null,
    fdvUsd: finiteOrNull(own?.fdv),
    marketCapUsd: finiteOrNull(own?.marketCap),
    priceChange24hPct: finiteOrNull(own?.priceChange?.h24),
    pairCreatedAt: created !== null && created > 0 ? new Date(created).toISOString() : null,
    topPairUrl: pool?.url ?? null,
    updatedAt: now.toISOString(),
    priceCheck: { status: verdict.status, by: verdict.by, seenUsd: verdict.seenUsd },
  };
}

type PoolsResult = { ok: true; pools: Pool[] } | { ok: false; status: number | null };

/**
 * One token's pools from DexScreener's token-pairs endpoint (up to 30: a token with more pools is counted by those, a floor
 * and never an overstatement). Paced like every request here; never throws.
 */
async function fetchPools(chain: ChainKey, dexChain: string, address: string, opts: DexScreenerOptions): Promise<PoolsResult> {
  if (!opts.ownPace) await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const res = await getJson(`${BASE_URL}/token-pairs/v1/${dexChain}/${address}`, PairArray, "dexscreener", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!res.ok) {
    opts.onError?.(res.error);
    return { ok: false, status: res.status };
  }
  return { ok: true, pools: poolsOf(chain, address, parsePairs(res.data)) };
}

/**
 * Market data for token addresses (public data only; wallet addresses must never be passed here).
 * Batches of 30 are requested one after another, paced to stay under the rate limit.
 *
 * The batch answer holds one pair per token, and not its deepest (3,531 tokens, 2026-12-23): it is taken only when `judgePrice` believes
 * it. Otherwise the independent sources are asked (`ask`), then the token's own pool list is read, and the verdict on all of its pools
 * stands, "no price" included. A token whose list could not be read is absent and reported through `onUndecided`; one without
 * a pair is absent. With `pools` every found token's list is read and its stablecoin and major pools are summed into `poolsUsd` and
 * `poolCount`; a list that could not be read leaves them unset. Never throws; problems go to `opts.onError`. A 429 stops the
 * remaining requests. Chains DexScreener does not cover (testnets, mock) return an empty map.
 */
export async function fetchMarketData(chain: ChainKey, addresses: readonly string[], opts: MarketDataOptions = {}): Promise<Map<string, TokenMarket>> {
  const result = new Map<string, TokenMarket>();
  const dexChain = dexscreenerChain(chain);
  if (!dexChain) return result;

  const wanted = [...new Set(addresses.map((a) => normalizeAsset(chain, a)))].filter((a) => isValidAddress(chain, a));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let limited = false;
  const lists = opts.lists ?? { left: Number.POSITIVE_INFINITY };
  const judge = (address: string, pools: readonly Pool[]) => {
    const { share, witnesses } = opts.witnesses?.(address) ?? { share: false, witnesses: [] };
    return judgePrice(pools, witnesses, { share, now: Date.now() });
  };

  const found = new Map<string, Pool[]>();
  for (const batch of chunk(wanted, BATCH_SIZE)) {
    if (!opts.ownPace) await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    const res = await getJson(`${BASE_URL}/tokens/v1/${dexChain}/${batch.join(",")}`, PairArray, "dexscreener", timeoutMs);
    if (!res.ok) {
      opts.onError?.(res.error);
      if (res.status === 429) {
        limited = true;
        break;
      }
      continue;
    }
    const pairs = parsePairs(res.data);
    for (const address of batch) {
      const pools = poolsOf(chain, address, pairs).filter((p) => p.isBase);
      if (pools.length > 0) found.set(address, pools);
    }
  }
  if (opts.ask && found.size > 0) await opts.ask([...found].map(([address, pools]) => ({ address, verdict: judge(address, pools) })));
  for (const [address, pools] of found) {
    let verdict = judge(address, pools);
    let depth: PoolDepth | null = null;
    const believed = accepted(verdict.status);
    if (opts.pools || !believed) {
      const list: PoolsResult = limited || (!believed && lists.left-- <= 0) ? { ok: false, status: null } : await fetchPools(chain, dexChain, address, opts);
      if (list.ok) {
        // The pair of the batch answer counts too: the list may leave it out.
        const all = [...list.pools, ...pools.filter((p) => !list.pools.some((q) => q.id !== null && q.id === p.id))];
        verdict = judge(address, all);
        depth = sumPools(list.pools, verdict.priceUsd);
      } else {
        if (list.status === 429) limited = true;
        if (!believed) {
          opts.onUndecided?.(address);
          continue;
        }
      }
    }
    const market = toMarket(verdict, new Date());
    result.set(address, depth ? { ...market, ...depth, poolsAt: market.updatedAt } : market);
  }
  return result;
}

/**
 * Finds tokens that are not in any list (by symbol, name or address). Results are grouped per token
 * and sorted by liquidity. Unverified by definition: no other source is asked, so a price needs a deep pool against a known coin.
 * Decimals are unknown. Never throws; returns [] on failure and reports through `opts.onError`.
 */
export async function searchTokens(query: string, opts: SearchOptions = {}): Promise<DiscoveredToken[]> {
  const q = query.trim();
  if (q.length < 2 || q.length > 100) return [];

  await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const res = await getJson(`${BASE_URL}/latest/dex/search?q=${encodeURIComponent(q)}`, SearchResponse, "dexscreener", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!res.ok) {
    opts.onError?.(res.error);
    return [];
  }

  const now = new Date();
  const pairs = parsePairs(res.data.pairs ?? []);
  const found: DiscoveredToken[] = [];
  const tokens = new Map<string, { chain: ChainKey; address: string; pair: Pair }>();
  for (const pair of pairs) {
    const chain = CHAIN_BY_DEXSCREENER_ID[pair.chainId];
    if (!chain || (opts.chain && chain !== opts.chain)) continue;
    const address = normalizeAsset(chain, pair.baseToken.address);
    if (isValidAddress(chain, address) && !tokens.has(`${chain}:${address}`)) tokens.set(`${chain}:${address}`, { chain, address, pair });
  }
  for (const { chain, address, pair } of tokens.values()) {
    const symbol = cleanText(pair.baseToken.symbol ?? "", 32);
    if (!symbol) continue;
    found.push({
      chain,
      address,
      symbol,
      name: cleanText(pair.baseToken.name ?? "", 100) || symbol,
      decimals: null,
      logoUrl: httpsUrlOrNull(pair.info?.imageUrl),
      source: "dexscreener",
      verified: false,
      tags: [],
      market: toMarket(judgePrice(poolsOf(chain, address, pairs), [], { share: false, now: now.getTime() }), now),
    });
  }
  found.sort((a, b) => (b.market.liquidityUsd ?? -1) - (a.market.liquidityUsd ?? -1));
  return found.slice(0, opts.limit ?? 20);
}
