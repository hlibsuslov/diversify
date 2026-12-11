import { z } from "zod";
import { normalizeAsset, type ChainKey, type TokenMarket } from "@diversify/shared";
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
const BATCH_SIZE = 30;

const DEXSCREENER_CHAIN: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };
const CHAIN_BY_DEXSCREENER_ID: Record<string, ChainKey> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };

const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const num = z.number().nullish();
const Pair = z.object({
  chainId: z.string(),
  url: z.string().nullish(),
  baseToken: z.object({ address: z.string(), name: z.string().nullish(), symbol: z.string().nullish() }),
  priceUsd: z.union([z.string(), z.number()]).nullish(),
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
  return liquidity(candidate) !== liquidity(current)
    ? liquidity(candidate) > liquidity(current)
    : volume(candidate) > volume(current);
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

/**
 * Market data for token addresses (public data only; wallet addresses must never be passed here).
 * Batches of 30 are requested one after another, paced to stay under the rate limit. For each token
 * the pair with the most liquidity where the token is the base asset is used. Tokens with no such
 * pair are absent from the result. Never throws; problems go to `opts.onError`. A 429 stops the
 * remaining batches. Chains DexScreener does not cover (testnets, mock) return an empty map.
 */
export async function fetchMarketData(
  chain: ChainKey,
  addresses: readonly string[],
  opts: DexScreenerOptions = {},
): Promise<Map<string, TokenMarket>> {
  const result = new Map<string, TokenMarket>();
  const dexChain = DEXSCREENER_CHAIN[chain];
  if (!dexChain) return result;

  const wanted = [...new Set(addresses.map((a) => normalizeAsset(chain, a)))].filter((a) => isValidAddress(chain, a));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (const batch of chunk(wanted, BATCH_SIZE)) {
    await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    const res = await getJson(`${BASE_URL}/tokens/v1/${dexChain}/${batch.join(",")}`, PairArray, "dexscreener", timeoutMs);
    if (!res.ok) {
      opts.onError?.(res.error);
      if (res.status === 429) break;
      continue;
    }
    const inBatch = new Set(batch);
    const now = new Date();
    const pairs = parsePairs(res.data).filter((p) => p.chainId === dexChain);
    for (const { address, pair } of bestPairs(pairs, () => chain).values()) {
      if (inBatch.has(address)) result.set(address, toMarket(pair, now));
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
  const res = await getJson(
    `${BASE_URL}/latest/dex/search?q=${encodeURIComponent(q)}`,
    SearchResponse,
    "dexscreener",
    opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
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
