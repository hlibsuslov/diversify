import type { ChainKey } from "@diversify/shared";
import type { TokenRef } from "./market-store.ts";
import type { Store } from "./store.ts";

export interface TokenPriceAnswer extends TokenRef {
  /** Null: asked, and it has none. */
  priceUsd: number | null;
  /** When the source measured it (ms). */
  at: number;
  askedAt: number;
}

/**
 * DefiLlama's price of a token on its chain, kept apart from the figures the panel shows (`tokens.quote` holds one source at a time, the
 * share's or the asset's first): what a DEX price is compared with (docs/adr/0017-trusted-prices.md).
 */
export class PriceWitnessStore {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  get(chain: ChainKey, address: string): TokenPriceAnswer | null {
    const r = this.store.db.prepare("SELECT price_usd, as_of, asked_at FROM price_witnesses WHERE chain = ? AND address = ?").get(chain, address);
    return r ? { chain, address, priceUsd: r.price_usd === null ? null : Number(r.price_usd), at: Number(r.as_of), askedAt: Number(r.asked_at) } : null;
  }

  /** The answer about `asked`: a token without a price in it is remembered as having none now. */
  save(asked: readonly TokenRef[], prices: readonly { chain: ChainKey; address: string; priceUsd: number; asOf: string }[]): void {
    const now = Date.now();
    const found = new Map(prices.map((p) => [`${p.chain}:${p.address}`, p]));
    this.store.transaction(() => {
      const put = this.store.db.prepare("INSERT OR REPLACE INTO price_witnesses (chain, address, price_usd, as_of, asked_at) VALUES (?, ?, ?, ?, ?)");
      for (const { chain, address } of asked) {
        const p = found.get(`${chain}:${address}`);
        put.run(chain, address, p?.priceUsd ?? null, p ? Date.parse(p.asOf) : now, now);
      }
    });
  }
}
