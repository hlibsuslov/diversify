import { z } from "zod";
import { CHAINS, MAINNET_CHAINS, NATIVE, TRUSTED_RANK_MAX, type ChainKey, type MarketQuote } from "@diversify/shared";
import { cleanText, createPacer, getJson, httpsUrlOrNull, type JsonResult, type ProviderOptions } from "./http.ts";

export interface CoinGeckoOptions extends ProviderOptions {
  /** Demo-tier key (x-cg-demo-api-key). Without one the keyless public limits apply. */
  apiKey?: string | undefined;
  /** Minimum gap between request starts, shared by all callers in the process. Default 2.5 s. */
  minIntervalMs?: number;
  /** Extra attempts after an HTTP 429. Default 3. */
  maxRetries?: number;
  /** First back-off after a 429; doubles on every further one. Default 10 s. */
  retryDelayMs?: number;
  /** How many top coins to rank. Default TRUSTED_RANK_MAX. */
  top?: number;
}

export type RankedChain = Extract<ChainKey, "ethereum" | "bsc" | "solana">;

/** A token on one of our chains that CoinGecko ranks by market cap, at CoinGecko's canonical contract. */
export interface RankedAsset {
  chain: RankedChain;
  /** NATIVE for ETH / BNB / SOL; EVM: lowercase 0x address; Solana: base58 mint. */
  address: string;
  coingeckoId: string;
  /** Market-cap rank, 1 = largest. */
  rank: number;
  symbol: string;
  name: string;
  logoUrl: string | null;
  marketCapUsd: number | null;
}

/** CoinGecko public API (keyless, or a demo key). Only public market data is requested. */
const BASE_URL = "https://api.coingecko.com/api/v3";
const KEY_HEADER = "x-cg-demo-api-key";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MIN_INTERVAL_MS = 2_500;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 10_000;
/** The largest page /coins/markets serves. */
const PAGE_SIZE = 250;
/** A market page is ~0.2 MB; the full coin list with platforms is ~4 MB. */
const MARKETS_MAX_BYTES = 5_000_000;
const COIN_LIST_MAX_BYTES = 30_000_000;
/** A page of /coins/markets with fewer than this share of its rows was cut: four pages of exactly 250 were read on 2026-12-22. */
const MIN_PAGE_SHARE = 0.9;

const bySlug = (slug: "coingeckoPlatform" | "coingeckoCoin"): Record<string, RankedChain> =>
  Object.fromEntries(MAINNET_CHAINS.flatMap((chain) => (CHAINS[chain].slugs?.[slug] ? [[CHAINS[chain].slugs[slug], chain as RankedChain]] : [])));

const CHAIN_BY_PLATFORM = bySlug("coingeckoPlatform");
/** Coins that are the gas token of one of our chains. They have no contract there: the asset is "native". */
const NATIVE_CHAIN_BY_COIN = bySlug("coingeckoCoin");

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const RowList = z.array(z.unknown());
/** The figures of a row, each on its own: a malformed one is dropped alone, and never costs the coin its rank. */
const figure = z.number().nullish().catch(null);
const MarketCoin = z.object({
  id: z.string().min(1).max(200),
  symbol: z.string(),
  name: z.string(),
  image: z.string().nullish(),
  market_cap: figure,
  market_cap_rank: z.number().int().positive().nullish(),
});
const CoinFigures = z.object({
  id: z.string().min(1).max(200),
  current_price: figure,
  market_cap: figure,
  total_volume: figure,
  price_change_percentage_24h: figure,
  last_updated: z.string().nullish().catch(null),
});
/** CoinGecko's clock may run a little ahead of ours; anything further ahead is not believed. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const ListCoin = z.object({
  id: z.string().min(1).max(200),
  platforms: z.record(z.string(), z.string().nullish()).nullish(),
});

/** The coin list had 20,612 rows on 2026-12-25: one with fewer than this was cut, and what it lacks says nothing. */
const MIN_LIST_ROWS = 10_000;
const NamedCoin = ListCoin.extend({ symbol: z.string(), name: z.string() });

/** A contract CoinGecko lists for one of its coins on a chain, with what it calls the coin. */
export interface ListedContract {
  coingeckoId: string;
  symbol: string;
  name: string;
  address: string;
}

/** The contracts on `chain` of the coins whose id matches: CoinGecko's own word for whose token an address is. Pure; skips malformed rows. */
export function listedContracts(coinList: readonly unknown[], chain: RankedChain, id: RegExp): ListedContract[] {
  const platform = CHAINS[chain].slugs?.coingeckoPlatform;
  const out = new Map<string, ListedContract>();
  for (const raw of coinList) {
    const parsed = NamedCoin.safeParse(raw);
    if (!parsed.success || !platform || !id.test(parsed.data.id)) continue;
    const address = contractAddress(chain, parsed.data.platforms?.[platform]);
    if (address && !out.has(address))
      out.set(address, { coingeckoId: parsed.data.id, symbol: cleanText(parsed.data.symbol, 32), name: cleanText(parsed.data.name, 100), address });
  }
  return [...out.values()];
}

/** listedContracts of the whole coin list (one request, ~4 MB). Null, reported through `opts.onError`, when it fails or comes cut. */
export async function fetchListedContracts(chain: RankedChain, id: RegExp, opts: CoinGeckoOptions = {}): Promise<ListedContract[] | null> {
  const list = await request(`${BASE_URL}/coins/list?include_platform=true`, RowList, "coingecko-list", COIN_LIST_MAX_BYTES, opts);
  if (!list.ok) {
    opts.onError?.(list.error);
    return null;
  }
  if (list.data.length < MIN_LIST_ROWS) {
    opts.onError?.(`coingecko-list: only ${list.data.length} coins`);
    return null;
  }
  return listedContracts(list.data, chain, id);
}

const waitForSlot = createPacer();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function contractAddress(chain: RankedChain, raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (chain === "solana") return SOLANA_ADDRESS.test(value) ? value : null;
  return EVM_ADDRESS.test(value) ? value.toLowerCase() : null;
}

/**
 * Joins the market ranking with CoinGecko's per-platform contract list. A rank belongs to the contract
 * CoinGecko lists for the coin on that platform and to nothing else: a token that merely shares the
 * symbol or name is never ranked. `markets` must be in rank order. Pure; skips malformed rows.
 */
export function mapRankedAssets(markets: readonly unknown[], coinList: readonly unknown[], top: number = TRUSTED_RANK_MAX): RankedAsset[] {
  const ranked = new Map<string, { rank: number; coin: z.output<typeof MarketCoin> }>();
  markets.forEach((raw, index) => {
    const parsed = MarketCoin.safeParse(raw);
    if (!parsed.success) return;
    const rank = parsed.data.market_cap_rank ?? index + 1;
    if (rank <= top && !ranked.has(parsed.data.id)) ranked.set(parsed.data.id, { rank, coin: parsed.data });
  });

  const platformsById = new Map<string, Record<string, string | null | undefined>>();
  for (const raw of coinList) {
    const parsed = ListCoin.safeParse(raw);
    if (parsed.success && ranked.has(parsed.data.id)) platformsById.set(parsed.data.id, parsed.data.platforms ?? {});
  }

  const out = new Map<string, RankedAsset>();
  const add = (chain: RankedChain, address: string, id: string) => {
    const { rank, coin } = ranked.get(id)!;
    const key = `${chain}:${address}`;
    if ((out.get(key)?.rank ?? Infinity) <= rank) return;
    const symbol = cleanText(coin.symbol, 32).toUpperCase();
    out.set(key, {
      chain,
      address,
      coingeckoId: id,
      rank,
      symbol,
      name: cleanText(coin.name, 100) || symbol,
      logoUrl: httpsUrlOrNull(coin.image),
      marketCapUsd: coin.market_cap ?? null,
    });
  };

  for (const id of ranked.keys()) {
    const nativeChain = NATIVE_CHAIN_BY_COIN[id];
    if (nativeChain) add(nativeChain, NATIVE, id);
    for (const [platform, raw] of Object.entries(platformsById.get(id) ?? {})) {
      const chain = CHAIN_BY_PLATFORM[platform];
      const address = chain ? contractAddress(chain, raw) : null;
      // A gas coin's own chain is covered by "native"; any contract listed there would be a wrapper.
      if (chain && address && chain !== nativeChain) add(chain, address, id);
    }
  }
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.chain.localeCompare(b.chain) || a.address.localeCompare(b.address));
}

/**
 * Each coin's price, market cap, every venue's 24h volume and 24h change from /coins/markets rows, as of CoinGecko's own
 * `last_updated` (`fetchedAt` when it gives none or an unreadable one). Pure; skips malformed rows and coins without a price.
 */
export function coinQuotes(markets: readonly unknown[], fetchedAt: string): Map<string, MarketQuote> {
  const out = new Map<string, MarketQuote>();
  for (const raw of markets) {
    const parsed = CoinFigures.safeParse(raw);
    if (!parsed.success || out.has(parsed.data.id)) continue;
    const c = parsed.data;
    const finite = (v: number | null | undefined) => (v != null && Number.isFinite(v) && v >= 0 ? v : null);
    const price = finite(c.current_price);
    if (price === null || price === 0) continue;
    const updated = c.last_updated ? Date.parse(c.last_updated) : Number.NaN;
    out.set(c.id, {
      priceUsd: price,
      marketCapUsd: finite(c.market_cap) || null,
      volume24hUsd: finite(c.total_volume),
      change24hPct: c.price_change_percentage_24h != null && Number.isFinite(c.price_change_percentage_24h) ? c.price_change_percentage_24h : null,
      scope: "asset",
      source: "coingecko",
      asOf: Number.isNaN(updated) || updated > Date.parse(fetchedAt) + MAX_CLOCK_SKEW_MS ? fetchedAt : new Date(updated).toISOString(),
    });
  }
  return out;
}

/** One GET, paced and retried on HTTP 429 with doubling back-off. Any other failure is returned as is. */
async function request<S extends z.ZodType>(url: string, schema: S, label: string, maxBytes: number, opts: CoinGeckoOptions): Promise<JsonResult<z.output<S>>> {
  const retries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const headers = opts.apiKey ? { [KEY_HEADER]: opts.apiKey } : undefined;
  for (let attempt = 0; ; attempt++) {
    await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    const res = await getJson(url, schema, label, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, { maxBytes, ...(headers && { headers }) });
    if (res.ok || res.status !== 429 || attempt >= retries) return res;
    await sleep((opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS) * 2 ** attempt);
  }
}

/**
 * The top coins by market cap with their canonical contracts on Ethereum, BNB Chain and Solana.
 * Requests run one at a time: the ranking in pages of 250, then the coin list with platforms.
 * All or nothing: if any request fails, or the ranking looks truncated, it reports through
 * `opts.onError` and returns null, so callers keep their previous ranks instead of half of new ones.
 */
export async function fetchCoinGeckoTop(opts: CoinGeckoOptions = {}): Promise<CoinGeckoTop | null> {
  const top = opts.top ?? TRUSTED_RANK_MAX;
  const markets = await fetchTopMarkets(top, opts);
  if (!markets) return null;

  const list = await request(`${BASE_URL}/coins/list?include_platform=true`, RowList, "coingecko-list", COIN_LIST_MAX_BYTES, opts);
  if (!list.ok) {
    opts.onError?.(list.error);
    return null;
  }
  const assets = mapRankedAssets(markets, list.data, top);
  if (!assets.some((a) => a.address !== NATIVE)) {
    opts.onError?.("coingecko-list: no coin has a contract");
    return null;
  }
  return { assets, quotes: coinQuotes(markets, new Date().toISOString()) };
}

/** The ranking with the market figures of each coin (`coinQuotes`), by CoinGecko id. */
export interface CoinGeckoTop {
  assets: RankedAsset[];
  quotes: Map<string, MarketQuote>;
}

/**
 * Market figures of the top coins only: the ranking's pages without the 4 MB coin list, for the sweep between daily rank syncs
 * (5 calls at the default top of 1000). Null on any failure or a truncated ranking, like fetchCoinGeckoTop.
 */
export async function fetchCoinGeckoQuotes(opts: CoinGeckoOptions = {}): Promise<Map<string, MarketQuote> | null> {
  const markets = await fetchTopMarkets(opts.top ?? TRUSTED_RANK_MAX, opts);
  return markets ? coinQuotes(markets, new Date().toISOString()) : null;
}

async function fetchTopMarkets(top: number, opts: CoinGeckoOptions): Promise<unknown[] | null> {
  const markets: unknown[] = [];
  for (let page = 1; page <= Math.ceil(top / PAGE_SIZE); page++) {
    const url = `${BASE_URL}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${PAGE_SIZE}&page=${page}`;
    const res = await request(url, RowList, "coingecko-markets", MARKETS_MAX_BYTES, opts);
    if (!res.ok) {
      opts.onError?.(res.error);
      return null;
    }
    // Not the end of the ranking: CoinGecko lists far more coins than `top`.
    if (res.data.length < PAGE_SIZE * MIN_PAGE_SHARE) {
      opts.onError?.(`coingecko-markets: only ${res.data.length} rows on page ${page}`);
      return null;
    }
    for (const row of res.data) markets.push(row);
  }
  return markets;
}
