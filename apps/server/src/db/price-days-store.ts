import type { ChainKey } from "@diversify/shared";
import type { TokenRef } from "./market-store.ts";
import { BOUGHT_AT, CONFIRMED_BUYS, type Store } from "./store.ts";

export interface BoughtToken extends TokenRef {
  /** UTC day of its first confirmed buy. */
  since: string;
}
export interface DayPrice extends TokenRef {
  day: string;
  priceUsd: number;
}

/** Closing prices by day of the tokens that were bought (market/price-history.ts writes them, the portfolio reads them). */
export class PriceDaysStore {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  /** Every token bought so far, in real or test trades. */
  bought(): BoughtToken[] {
    return this.store.db
      .prepare(
        `SELECT chain, asset_out AS address, substr(MIN(${BOUGHT_AT}), 1, 10) AS since FROM ${CONFIRMED_BUYS} AND asset_out IS NOT NULL
         GROUP BY chain, asset_out ORDER BY chain, asset_out`,
      )
      .all()
      .map((r) => ({ chain: r.chain as ChainKey, address: String(r.address), since: String(r.since) }));
  }

  asked(t: TokenRef): { from: string; to: string } | null {
    const row = this.store.db.prepare("SELECT from_day, to_day FROM price_days_asked WHERE chain = ? AND address = ?").get(t.chain, t.address);
    return row ? { from: String(row.from_day), to: String(row.to_day) } : null;
  }

  /** Whether the provider ever had a price for it. */
  hasCloses(t: TokenRef): boolean {
    return (
      this.store.db.prepare("SELECT 1 FROM price_days WHERE chain = ? AND address = ? AND source = 'defillama' LIMIT 1").get(t.chain, t.address) !== undefined
    );
  }

  /** Stores an answer and that these days were asked for, whether or not each token had a price. */
  saveCloses(tokens: readonly TokenRef[], from: string, to: string, prices: readonly DayPrice[]): void {
    this.store.transaction(() => {
      const put = this.store.db.prepare("INSERT OR REPLACE INTO price_days (chain, address, day, price_usd, source) VALUES (?, ?, ?, ?, 'defillama')");
      for (const p of prices) if (p.day >= from && p.day <= to) put.run(p.chain, p.address, p.day, p.priceUsd);
      const mark = this.store.db.prepare(
        `INSERT INTO price_days_asked (chain, address, from_day, to_day) VALUES (?, ?, ?, ?)
         ON CONFLICT (chain, address) DO UPDATE SET from_day = MIN(from_day, excluded.from_day), to_day = MAX(to_day, excluded.to_day)`,
      );
      for (const t of tokens) mark.run(t.chain, t.address, from, to);
    });
  }

  /** The price seen now as the day's close so far; a provider's close is never replaced by it. */
  saveOwn(prices: readonly DayPrice[]): void {
    this.store.transaction(() => {
      const put = this.store.db.prepare(
        `INSERT INTO price_days (chain, address, day, price_usd, source) VALUES (?, ?, ?, ?, 'own')
         ON CONFLICT (chain, address, day) DO UPDATE SET price_usd = excluded.price_usd WHERE source = 'own'`,
      );
      for (const p of prices) put.run(p.chain, p.address, p.day, p.priceUsd);
    });
  }

  /** Every day known of one token. */
  days(t: TokenRef): Map<string, number> {
    const read = this.store.db.prepare("SELECT day, price_usd FROM price_days WHERE chain = ? AND address = ?");
    // Pairs, not objects: a portfolio reads years of days for every token it ever bought.
    read.setReturnArrays(true);
    return new Map(read.all(t.chain, t.address) as unknown as [string, number][]);
  }
}
