import { z } from "zod";
import { CHAIN_STABLES, normalizeAsset, type ChainKey, type TokenMarket } from "@diversify/shared";
import { STABLECOINS } from "../../engine/prices.ts";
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

const DEXSCREENER_CHAIN: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };
const CHAIN_BY_DEXSCREENER_ID: Record<string, ChainKey> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };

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
  pairAddress: z.string().nullish(),
  quoteToken: z.object({ address: z.string() }).nullish(),
  priceChange: z.object({ h24: num }).nullish(),
  volume: z.object({ h24: num }).nullish(),
  liquidity: z.object({ usd: num }).nullish(),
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

/** Deeper liquidity wins; 24h volume breaks ties. A pair without liquidity data ranks last. */
function isBetterPair(candidate: Pair, current: Pair): boolean {
  const liquidity = (p: Pair) => finiteOrNull(p.liquidity?.usd) ?? -1;
  const volume = (p: Pair) => finiteOrNull(p.volume?.h24) ?? -1;
  return liquidity(candidate) !== liquidity(current) ? liquidity(candidate) > liquidity(current) : volume(candidate) > volume(current);
}

function toMarket(pair: Pair, now: Date): TokenMarket {
  const created = finiteOrNull(pair.pairCreatedAt);
  return {
    priceUsd: finiteOrNull(pair.priceUsd),
    liquidityUsd: finiteOrNull(pair.liquidity?.usd),
    volume24hUsd: finiteOrNull(pair.volume?.h24),
    fdvUsd: finiteOrNull(pair.fdv),
    marketCapUsd: finiteOrNull(pair.marketCap),
    priceChange24hPct: finiteOrNull(pair.priceChange?.h24),
    pairCreatedAt: created !== null && created > 0 ? new Date(created).toISOString() : null,
    topPairUrl: httpsUrlOrNull(pair.url),
    updatedAt: now.toISOString(),
  };
}

/** Best pair per token where the token is the base asset, keyed by `chain:normalizedAddress`. */
function bestPairs(pairs: readonly Pair[], chainOf: (pair: Pair) => ChainKey | undefined): Map<string, { chain: ChainKey; address: string; pair: Pair }> {
  const best = new Map<string, { chain: ChainKey; address: string; pair: Pair }>();
  for (const pair of pairs) {
    const chain = chainOf(pair);
    if (!chain) continue;
    const address = normalizeAsset(chain, pair.baseToken.address);
    if (!isValidAddress(chain, address)) continue;
    const key = `${chain}:${address}`;
    const current = best.get(key);
    if (!current || isBetterPair(pair, current.pair)) best.set(key, { chain, address, pair });
  }
  return best;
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

/**
 * The sum of a token's pools whose other side is a stablecoin of the chain or a major, and how many. Pools against anything else
 * are left out (NVDAon on BNB, 2026-12-17: $161k of pools, 98% against one meme coin, and it fills nothing). Pure: `raw` is
 * DexScreener's pair list of the token (token-pairs endpoint).
 */
export function poolDepth(chain: ChainKey, token: string, raw: readonly unknown[]): PoolDepth {
  const dexChain = DEXSCREENER_CHAIN[chain];
  const self = normalizeAsset(chain, token);
  const counted = countedSides(chain);
  const seen = new Set<string>();
  let poolsUsd = 0;
  let poolCount = 0;
  for (const pair of parsePairs(raw)) {
    if (pair.chainId !== dexChain || !pair.quoteToken) continue;
    const base = normalizeAsset(chain, pair.baseToken.address);
    const quote = normalizeAsset(chain, pair.quoteToken.address);
    const other = base === self ? quote : quote === self ? base : null;
    const usd = finiteOrNull(pair.liquidity?.usd);
    if (other === null || !counted.has(other) || usd === null || usd <= 0) continue;
    const id = pair.pairAddress ? normalizeAsset(chain, pair.pairAddress) : null;
    if (id !== null) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    poolsUsd += usd;
    poolCount++;
  }
  return { poolsUsd: Math.round(poolsUsd * 100) / 100, poolCount };
}

type PoolsResult = { ok: true; depth: PoolDepth } | { ok: false; status: number | null };

/**
 * One token's pools from DexScreener's token-pairs endpoint (up to 30, deepest first: a token with more pools is counted by its 30
 * deepest, a floor and never an overstatement). Paced like every request here; never throws.
 */
async function fetchPoolDepth(chain: ChainKey, dexChain: string, address: string, opts: DexScreenerOptions): Promise<PoolsResult> {
  await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const res = await getJson(`${BASE_URL}/token-pairs/v1/${dexChain}/${address}`, PairArray, "dexscreener", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!res.ok) {
    opts.onError?.(res.error);
    return { ok: false, status: res.status };
  }
  return { ok: true, depth: poolDepth(chain, address, res.data) };
}

/**
 * Market data for token addresses (public data only; wallet addresses must never be passed here).
 * Batches of 30 are requested one after another, paced to stay under the rate limit. For each token
 * the pair with the most liquidity where the token is the base asset is used. Tokens with no such
 * pair are absent from the result. With `pools`, each found token's pool list is read too (one paced request
 * each) and its stablecoin and major pools are summed into `poolsUsd` and `poolCount`; a token whose list could
 * not be read keeps those fields unset. Never throws; problems go to `opts.onError`. A 429 stops the
 * remaining requests. Chains DexScreener does not cover (testnets, mock) return an empty map.
 */
export async function fetchMarketData(chain: ChainKey, addresses: readonly string[], opts: MarketDataOptions = {}): Promise<Map<string, TokenMarket>> {
  const result = new Map<string, TokenMarket>();
  const dexChain = DEXSCREENER_CHAIN[chain];
  if (!dexChain) return result;

  const wanted = [...new Set(addresses.map((a) => normalizeAsset(chain, a)))].filter((a) => isValidAddress(chain, a));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let limited = false;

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
    const inBatch = new Set(batch);
    const now = new Date();
    const pairs = parsePairs(res.data).filter((p) => p.chainId === dexChain);
    for (const { address, pair } of bestPairs(pairs, () => chain).values()) {
      if (inBatch.has(address)) result.set(address, toMarket(pair, now));
    }
  }
  if (opts.pools) {
    for (const [address, market] of result) {
      if (limited) break;
      const pools = await fetchPoolDepth(chain, dexChain, address, opts);
      if (pools.ok) result.set(address, { ...market, ...pools.depth, poolsAt: market.updatedAt });
      else if (pools.status === 429) limited = true;
    }
  }
  return result;
}

/**
 * Finds tokens that are not in any list (by symbol, name or address). Results are grouped per token
 * using its deepest-liquidity pair and sorted by liquidity. Unverified by definition; decimals are
 * unknown. Never throws; returns [] on failure and reports through `opts.onError`.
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
  for (const { chain, address, pair } of bestPairs(pairs, (p) => CHAIN_BY_DEXSCREENER_ID[p.chainId]).values()) {
    if (opts.chain && chain !== opts.chain) continue;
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
      market: toMarket(pair, now),
    });
  }
  found.sort((a, b) => (b.market.liquidityUsd ?? -1) - (a.market.liquidityUsd ?? -1));
  return found.slice(0, opts.limit ?? 20);
}
