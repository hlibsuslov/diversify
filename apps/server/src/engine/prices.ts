import { NATIVE, type PriceBasis, toFloat, type ChainKey } from "@diversify/shared";
import { findMockToken, MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../chains/mock/driver.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";

/**
 * Approximate USD prices for limits and reporting. Never used to size on-chain minimum outputs —
 * those come from DEX quotes. Stablecoins are pinned at $1; everything else uses
 * market data that passed the check of TokenCatalog.refreshMarket: a price that is not believed is null here.
 */
export const WRAPPED_NATIVE: Partial<Record<ChainKey, string>> = {
  ethereum: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  bsc: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  solana: "So11111111111111111111111111111111111111112",
};

export const STABLECOINS: Partial<Record<ChainKey, string[]>> = {
  ethereum: [
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", // USDC
    "0xdac17f958d2ee523a2206206994597c13d831ec7", // USDT
    "0x6b175474e89094c44da98b954eedeac495271d0f", // DAI
  ],
  bsc: [
    "0x55d398326f99059ff775485246999027b3197955", // USDT
    "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", // USDC
    "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409", // FDUSD
  ],
  solana: [
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  ],
  mock: [MOCK_TOKENS[0]!.address],
};

const TTL_MS = 5 * 60_000;
/** The oldest market price a limit may rest on: the ordinary refresh (TTL_MS) and two failed ones. */
const LIMIT_MAX_AGE_MS = 15 * 60_000;

export class PriceService {
  /** `readAt`: when the market price in the entry was read, kept with it so that no limit takes an old price for a fresh one. */
  private cache = new Map<string, { price: number | null; readAt: number | null; at: number }>();
  private catalog: TokenCatalog;

  constructor(catalog: TokenCatalog) {
    this.catalog = catalog;
  }

  async priceUsd(chain: ChainKey, asset: string): Promise<number | null> {
    if (chain === "mock") return asset === NATIVE ? MOCK_NATIVE_PRICE_USD : (findMockToken(asset)?.priceUsd ?? null);
    if (STABLECOINS[chain]?.includes(asset)) return 1;
    const lookup = asset === NATIVE ? WRAPPED_NATIVE[chain] : asset;
    if (!lookup) return null; // testnets: no meaningful USD price
    const k = `${chain}:${lookup}`;
    const hit = this.cache.get(k);
    // A newer price stored since (another refresh) replaces the entry.
    if (hit && Date.now() - hit.at < TTL_MS && hit.readAt === this.catalog.marketReadAt(chain, lookup)) return hit.price;
    const price = await this.catalog.marketPrice(chain, lookup, TTL_MS);
    this.cache.set(k, { price, readAt: this.catalog.marketReadAt(chain, lookup), at: Date.now() });
    return price;
  }

  /** The price as it is stored now, without a request: for reads that show many assets at once (the market service keeps held ones fresh). */
  storedPrice(chain: ChainKey, asset: string): { usd: number; old: boolean; basis: PriceBasis } | null {
    if (chain === "mock") {
      const usd = asset === NATIVE ? MOCK_NATIVE_PRICE_USD : findMockToken(asset)?.priceUsd;
      return usd === undefined ? null : { usd, old: false, basis: "market" };
    }
    if (isStable(chain, asset)) return { usd: 1, old: false, basis: "market" };
    const lookup = asset === NATIVE ? WRAPPED_NATIVE[chain] : asset;
    return lookup ? this.catalog.storedPrice(chain, lookup) : null;
  }

  /**
   * What a holding counts as (weights, the split of the next batch): its believed market price, asked for when due, else the stored value
   * from independent sources or the last believed price. Null when nothing can be trusted.
   */
  async worthUsd(chain: ChainKey, asset: string, amount: bigint): Promise<number | null> {
    await this.priceUsd(chain, asset).catch(() => null);
    const price = this.storedPrice(chain, asset);
    return price && toFloat(amount, await this.catalog.decimals(chain, asset)) * price.usd;
  }

  /** The asset's pools and the independent sources contradict each other: what it costs can't be told now. */
  inConflict(chain: ChainKey, asset: string): boolean {
    if (chain === "mock" || isStable(chain, asset)) return false;
    const lookup = asset === NATIVE ? WRAPPED_NATIVE[chain] : asset;
    return lookup !== undefined && this.catalog.priceStatus(chain, lookup) === "conflict";
  }

  /** What an amount was worth at the last price that was believed, however old: only for a check that can but hold a buy back. */
  async lastValueUsd(chain: ChainKey, asset: string, amount: bigint): Promise<number | null> {
    const now = await this.valueUsd(chain, asset, amount);
    if (now !== null) return now;
    const lookup = asset === NATIVE ? WRAPPED_NATIVE[chain] : asset;
    const price = lookup ? this.catalog.lastBelievedPrice(chain, lookup) : null;
    return price === null ? null : toFloat(amount, await this.catalog.decimals(chain, asset)) * price;
  }

  async valueUsd(chain: ChainKey, asset: string, amount: bigint): Promise<number | null> {
    const price = await this.priceUsd(chain, asset);
    if (price === null) return null;
    const decimals = await this.catalog.decimals(chain, asset);
    return toFloat(amount, decimals) * price;
  }

  /**
   * What an amount is worth for a limit that must hold (sends by API keys, ADR 0009): null unless the price is above zero and was read
   * lately. priceUsd falls back to the last price it ever saw, which is fine to show and not to count.
   */
  async limitValueUsd(chain: ChainKey, asset: string, amount: bigint): Promise<number | null> {
    const price = await this.priceUsd(chain, asset);
    if (price === null || !(price > 0)) return null;
    if (Date.now() > this.limitGoodUntil(chain, asset)) return null;
    return toFloat(amount, await this.catalog.decimals(chain, asset)) * price;
  }

  /** Unix ms until which limitValueUsd's price of this asset counts; 0 when it was never read. */
  limitGoodUntil(chain: ChainKey, asset: string): number {
    if (chain === "mock" || isStable(chain, asset)) return Number.POSITIVE_INFINITY;
    const readAt = this.catalog.marketReadAt(chain, asset === NATIVE ? WRAPPED_NATIVE[chain]! : asset);
    return readAt === null ? 0 : readAt + LIMIT_MAX_AGE_MS;
  }

  /** Base-unit amount of `asset` worth `usd`, or null without a price. */
  async amountForUsd(chain: ChainKey, asset: string, usd: number): Promise<bigint | null> {
    const price = await this.priceUsd(chain, asset);
    if (!price) return null;
    const decimals = await this.catalog.decimals(chain, asset);
    // 1e6 fixed-point keeps sub-cent precision without float overflow in BigInt conversion.
    return (BigInt(Math.floor((usd / price) * 1e6)) * 10n ** BigInt(decimals)) / 1_000_000n;
  }
}

export function isStable(chain: ChainKey, asset: string): boolean {
  return STABLECOINS[chain]?.includes(asset) ?? false;
}
