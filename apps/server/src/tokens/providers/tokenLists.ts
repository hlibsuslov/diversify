import { z } from "zod";
import type { ChainKey, StockProvider } from "@diversify/shared";
import { cleanText, getJson, httpsUrlOrNull, LIST_MAX_BYTES, type ProviderOptions } from "./http.ts";

/** A token as listed by a public token list, before on-chain or market enrichment. */
export interface TokenSeed {
  chain: ChainKey;
  /** EVM: lowercase 0x address. Solana: base58 mint. */
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  logoUrl: string | null;
  /** List the token came from: uniswap, pancakeswap, coingecko, jupiter. */
  source: string;
  /** Curated by the list maintainers (Uniswap, PancakeSwap, Jupiter verified). CoinGecko entries are not. */
  verified: boolean;
  tags: string[];
}

/** A tokenized stock or ETF (xStocks, Ondo Global Markets, bStocks, Backpack Securities). Decimals are null when the provider does not report them. */
export type StockSeed = Omit<TokenSeed, "decimals"> & {
  decimals: number | null;
  stock: {
    provider: StockProvider;
    /** Underlying ticker, e.g. TSLA. */
    ticker: string;
    isin: string | null;
    /** The underlying share's ISIN. */
    underlyingIsin?: string | null;
    /** Where the share is listed; missing when the list didn't say this time (the stored one stays). */
    listing?: { country: string | null; mic: string | null };
    /** The list left out the share's ticker or ISIN this time: the stored share stays, and a new token waits. */
    shareUnread?: true;
    /** The issuer halted trading or minting: never buy while true. */
    halted: boolean;
    /**
     * Set when `halted` doesn't rest on the issuer's own halt: "redeem_only", true because the token can only be given back; "unread",
     * false because the halt, or what may be done with it, couldn't be read.
     */
    haltDoubt?: "redeem_only" | "unread";
    /** Corporate-action multiplier when the list carries one (bStocks) or the mint does (Backpack); otherwise it is read later or stays unknown. */
    multiplier?: number | null;
  };
};

export interface TokenListOptions extends ProviderOptions {
  /** Also merge CoinGecko's per-platform lists (large, unverified). Default off. */
  includeCoinGecko?: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// Public, keyless endpoints. Jupiter's lite API is the free tier of api.jup.ag.
const JUPITER_VERIFIED_URL = "https://api.jup.ag/tokens/v2/tag?query=verified";

export interface EvmListSource {
  source: string;
  url: string;
  chainId: number;
  verified: boolean;
  /** Only fetched with includeCoinGecko. */
  optional?: boolean;
}

/** Order is priority: when a token is in several lists the first one wins. */
const EVM_SOURCES: Partial<Record<ChainKey, EvmListSource[]>> = {
  ethereum: [
    { source: "uniswap", url: "https://tokens.uniswap.org", chainId: 1, verified: true },
    { source: "coingecko", url: "https://tokens.coingecko.com/uniswap/all.json", chainId: 1, verified: false, optional: true },
  ],
  sepolia: [{ source: "uniswap", url: "https://tokens.uniswap.org", chainId: 11155111, verified: true }],
  bsc: [
    { source: "pancakeswap", url: "https://tokens.pancakeswap.finance/pancakeswap-extended.json", chainId: 56, verified: true },
    { source: "coingecko", url: "https://tokens.coingecko.com/binance-smart-chain/all.json", chainId: 56, verified: false, optional: true },
  ],
};

export const EvmListFile = z.object({ tokens: z.array(z.unknown()) });
const EvmListToken = z.object({
  chainId: z.number(),
  address: z.string(),
  symbol: z.string(),
  name: z.string(),
  decimals: z.number().int().min(0).max(255),
  logoURI: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
});

const JupiterList = z.array(z.unknown());
const JupiterToken = z.object({
  id: z.string(),
  symbol: z.string(),
  name: z.string(),
  decimals: z.number().int().min(0).max(255),
  icon: z.string().nullish(),
  isVerified: z.boolean().nullish(),
  tags: z.array(z.string()).nullish(),
});
const JUPITER_SKIPPED_TAGS = new Set(["deprecated", "duplicate"]);

function cleanTags(tags: readonly string[] | null | undefined, drop: ReadonlySet<string> = new Set()): string[] {
  const out = new Set<string>();
  for (const tag of tags ?? []) {
    const clean = cleanText(tag, 32).toLowerCase();
    if (clean && !drop.has(clean)) out.add(clean);
  }
  return [...out];
}

export function parseEvmTokens(chain: ChainKey, source: EvmListSource, rawTokens: readonly unknown[]): TokenSeed[] {
  const seeds: TokenSeed[] = [];
  for (const raw of rawTokens) {
    const parsed = EvmListToken.safeParse(raw);
    if (!parsed.success || parsed.data.chainId !== source.chainId || !EVM_ADDRESS.test(parsed.data.address)) continue;
    const t = parsed.data;
    const symbol = cleanText(t.symbol, 32);
    if (!symbol) continue;
    seeds.push({
      chain,
      address: t.address.toLowerCase(),
      symbol,
      name: cleanText(t.name, 100) || symbol,
      decimals: t.decimals,
      logoUrl: httpsUrlOrNull(t.logoURI),
      source: source.source,
      verified: source.verified,
      tags: cleanTags(t.tags),
    });
  }
  return seeds;
}

function parseJupiterTokens(chain: ChainKey, rawTokens: readonly unknown[]): TokenSeed[] {
  const seeds: TokenSeed[] = [];
  for (const raw of rawTokens) {
    const parsed = JupiterToken.safeParse(raw);
    if (!parsed.success || !SOLANA_ADDRESS.test(parsed.data.id)) continue;
    const t = parsed.data;
    const tags = cleanTags(t.tags, new Set(["verified"]));
    if (tags.some((tag) => JUPITER_SKIPPED_TAGS.has(tag))) continue;
    const symbol = cleanText(t.symbol, 32);
    if (!symbol) continue;
    seeds.push({
      chain,
      address: t.id,
      symbol,
      name: cleanText(t.name, 100) || symbol,
      decimals: t.decimals,
      logoUrl: httpsUrlOrNull(t.icon),
      source: "jupiter",
      verified: t.isVerified !== false,
      tags,
    });
  }
  return seeds;
}

async function fetchEvmSource(chain: ChainKey, source: EvmListSource, opts: TokenListOptions): Promise<TokenSeed[]> {
  const res = await getJson(source.url, EvmListFile, source.source, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, { maxBytes: LIST_MAX_BYTES });
  if (!res.ok) {
    opts.onError?.(res.error);
    return [];
  }
  return parseEvmTokens(chain, source, res.data.tokens);
}

async function fetchJupiterVerified(chain: ChainKey, opts: TokenListOptions): Promise<TokenSeed[]> {
  const res = await getJson(JUPITER_VERIFIED_URL, JupiterList, "jupiter", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, { maxBytes: LIST_MAX_BYTES });
  if (!res.ok) {
    opts.onError?.(res.error);
    return [];
  }
  return parseJupiterTokens(chain, res.data);
}

/**
 * Public token list(s) for a chain. Never throws: a failing list is skipped and reported through
 * `opts.onError`. Chains without a public list (testnets other than Sepolia, mock) return [].
 * Addresses are deduplicated; the first source in priority order wins.
 */
export async function fetchTokenList(chain: ChainKey, opts: TokenListOptions = {}): Promise<TokenSeed[]> {
  let lists: TokenSeed[][];
  if (chain === "solana") {
    lists = [await fetchJupiterVerified(chain, opts)];
  } else {
    const sources = (EVM_SOURCES[chain] ?? []).filter((s) => !s.optional || opts.includeCoinGecko);
    lists = await Promise.all(sources.map((s) => fetchEvmSource(chain, s, opts)));
  }

  const byAddress = new Map<string, TokenSeed>();
  for (const seed of lists.flat()) {
    if (!byAddress.has(seed.address)) byAddress.set(seed.address, seed);
  }
  return [...byAddress.values()];
}
