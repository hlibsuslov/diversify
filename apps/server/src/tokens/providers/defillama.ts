import type { ChainKey } from "@diversify/shared";
import { z } from "zod";
import { getJson, type ProviderOptions } from "./http.ts";

/**
 * DefiLlama's coin prices, for tokens DexScreener has no pair for. Keyless; the free host has a rate limit without a published number
 * (api-docs.defillama.com/llms.txt, read 2026-12-22). Measured the same day on 270 tokens of CoinGecko's lists: DexScreener had no pair
 * for 182, DefiLlama priced 108 of those. It gives a price with its own time and a confidence, no volume, change or market cap.
 */
const BASE_URL = "https://coins.llama.fi/prices/current";
const DEFAULT_TIMEOUT_MS = 10_000;
/** Tokens a request: 50 addresses keep the URL under 3 kB. */
export const LLAMA_BATCH = 50;
/** Its own measure, 0 to 1. Below this the sources behind the price disagree, or the pool is thin. */
const MIN_CONFIDENCE = 0.9;

const LLAMA_CHAIN: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };

const Prices = z.object({ coins: z.record(z.string(), z.unknown()) });
const Coin = z.object({ price: z.number().positive(), timestamp: z.number().positive(), confidence: z.number() });

export interface LlamaPrice {
  chain: ChainKey;
  address: string;
  priceUsd: number;
  /** When DefiLlama measured it, never later than now. */
  asOf: string;
}

/** Prices of at most LLAMA_BATCH tokens in one request. Null on failure (reported through `onError`); a token without a price is absent. */
export async function fetchLlamaPrices(tokens: readonly { chain: ChainKey; address: string }[], opts: ProviderOptions = {}): Promise<LlamaPrice[] | null> {
  const byId = new Map(
    tokens.slice(0, LLAMA_BATCH).flatMap((t) => (LLAMA_CHAIN[t.chain] ? [[`${LLAMA_CHAIN[t.chain]}:${t.address}`.toLowerCase(), t] as const] : [])),
  );
  if (byId.size === 0) return [];
  const ids = [...byId.values()].map((t) => `${LLAMA_CHAIN[t.chain]}:${t.address}`);
  const res = await getJson(`${BASE_URL}/${ids.join(",")}`, Prices, "defillama", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!res.ok) {
    opts.onError?.(res.error);
    return null;
  }
  return Object.entries(res.data.coins).flatMap(([id, raw]) => {
    const token = byId.get(id.toLowerCase());
    const coin = Coin.safeParse(raw);
    if (!token || !coin.success || coin.data.confidence < MIN_CONFIDENCE) return [];
    return [
      { chain: token.chain, address: token.address, priceUsd: coin.data.price, asOf: new Date(Math.min(Date.now(), coin.data.timestamp * 1000)).toISOString() },
    ];
  });
}
