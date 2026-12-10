import { z } from "zod";
import { chunk, createPacer, getJson, type ProviderOptions } from "./http.ts";

export interface JupiterPrice {
  priceUsd: number;
  liquidityUsd: number | null;
  priceChange24hPct: number | null;
  decimals: number | null;
}

export interface JupiterPriceOptions extends ProviderOptions {
  /** Minimum gap between request starts. The keyless lite API allows only a few requests per window. Default 1500 ms. */
  minIntervalMs?: number;
}

// Keyless free tier of Jupiter's Price API v3. Accepts up to 50 mints per request.
const PRICE_URL = "https://api.jup.ag/price/v3";
const BATCH_SIZE = 50;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_INTERVAL_MS = 1_500;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const num = z.number().nullish();
const PriceResponse = z.record(z.string(), z.unknown());
const PriceEntry = z.object({ usdPrice: z.number().nonnegative(), liquidity: num, priceChange24h: num, decimals: num });

const waitForSlot = createPacer();

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * USD prices for Solana mints (public mint addresses only). Mints Jupiter has no price for are absent
 * from the result. Never throws; problems go to `opts.onError`. A 429 stops the remaining batches.
 */
export async function fetchJupiterPrices(
  mints: readonly string[],
  opts: JupiterPriceOptions = {},
): Promise<Map<string, JupiterPrice>> {
  const result = new Map<string, JupiterPrice>();
  const wanted = [...new Set(mints)].filter((m) => SOLANA_ADDRESS.test(m));

  for (const batch of chunk(wanted, BATCH_SIZE)) {
    await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    const res = await getJson(`${PRICE_URL}?ids=${batch.join(",")}`, PriceResponse, "jupiter-price", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (!res.ok) {
      opts.onError?.(res.error);
      if (res.status === 429) break;
      continue;
    }
    for (const mint of batch) {
      const entry = PriceEntry.safeParse(res.data[mint]);
      if (!entry.success) continue;
      result.set(mint, {
        priceUsd: entry.data.usdPrice,
        liquidityUsd: finiteOrNull(entry.data.liquidity),
        priceChange24hPct: finiteOrNull(entry.data.priceChange24h),
        decimals: finiteOrNull(entry.data.decimals),
      });
    }
  }
  return result;
}
