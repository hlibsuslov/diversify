import type { ChainKey } from "@diversify/shared";
import { errorMessage } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../engine/events.ts";
import { fetchCoinGeckoQuotes, type CoinGeckoOptions } from "../tokens/providers/coingecko.ts";
import { QUOTES_SWEPT_KEY } from "../tokens/catalog.ts";

/**
 * CoinGecko's figures for the top 1000 every 30 min: 4 calls a sweep, ~5.8k a month. The Demo plan allows 100 calls/min and 10k
 * credits/month; the keyless API is limited per IP with no published number (docs.coingecko.com/reference/common-errors-rate-limit,
 * coingecko.com/en/api/pricing, read 2026-12-19). The daily rank sync writes the same figures and counts as a sweep.
 */
export const COINGECKO_SWEEP_MS = 30 * 60_000;
const QUOTE_CHAINS: readonly ChainKey[] = ["ethereum", "bsc", "solana"];

export interface MarketDataDeps {
  store: Store;
  bus: EventBus;
  chainEnabled: (chain: ChainKey) => boolean;
  coingecko?: Omit<CoinGeckoOptions, "onError">;
  sweepMs?: number;
}

/**
 * Keeps the market figures the panel shows (price, market cap, 24h volume and change) fresh, each with its source and time. Reads
 * never wait for it: a list shows what is stored, with its age, and the sweeps replace it. A failed fetch keeps the old values.
 */
export class MarketDataService {
  private deps: MarketDataDeps;
  private sweeping: Promise<number> | null = null;

  constructor(deps: MarketDataDeps) {
    this.deps = deps;
  }

  /** Writes CoinGecko's figures to every token of each ranked asset, on every chain. Returns tokens written; 0 when skipped. */
  sweepCoinGecko(force = false): Promise<number> {
    this.sweeping ??= this.runCoinGecko(force).finally(() => (this.sweeping = null));
    return this.sweeping;
  }

  private async runCoinGecko(force: boolean): Promise<number> {
    const { store, bus } = this.deps;
    if (!store.getSettings().marketData.tokenLists || !QUOTE_CHAINS.some((c) => this.deps.chainEnabled(c))) return 0;
    const last = store.getKv<string>(QUOTES_SWEPT_KEY);
    if (!force && last && Date.now() - Date.parse(last) < (this.deps.sweepMs ?? COINGECKO_SWEEP_MS)) return 0;
    const errors: string[] = [];
    // Tried either way (a failure, a throw): a failing CoinGecko is asked again at the next sweep, not at every check.
    store.setKv(QUOTES_SWEPT_KEY, new Date().toISOString());
    try {
      const quotes = await fetchCoinGeckoQuotes({ ...this.deps.coingecko, onError: (m) => errors.push(m) });
      if (!quotes) {
        bus.logThrottled(
          "market:coingecko",
          6 * 3_600_000,
          "warn",
          "market.coingecko",
          `CoinGecko prices not updated, keeping the last ones: ${errors.join("; ") || "no data"}`,
        );
        return 0;
      }
      return store.setAssetQuotes(quotes);
    } catch (err) {
      bus.logThrottled("market:coingecko", 6 * 3_600_000, "warn", "market.coingecko", `CoinGecko prices failed, keeping the last ones: ${errorMessage(err)}`);
      return 0;
    }
  }
}
