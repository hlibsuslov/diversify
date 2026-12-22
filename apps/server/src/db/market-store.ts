import { MAX_WATCHED_KEPT, normalizeAsset, type ChainKey, type WatchToken } from "@diversify/shared";
import type { Store } from "./store.ts";

/** What the market data service keeps besides the tokens' own figures: the owner's watchlist (more follows with the refresh). */
export class MarketStore {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private get db() {
    return this.store.db;
  }

  // ---------- watchlist ----------

  watchlist(): WatchToken[] {
    return this.db
      .prepare("SELECT chain, address FROM watchlist ORDER BY position")
      .all()
      .map((r) => ({ chain: r.chain as ChainKey, address: String(r.address) }));
  }

  /** Adds tokens at the end, those already followed left where they are. False, with nothing added, when the list would grow over its limit. */
  watch(tokens: readonly WatchToken[]): boolean {
    return this.store.transaction(() => {
      const followed = new Set(this.watchlist().map((t) => `${t.chain}:${t.address}`));
      const added = new Map(tokens.map((t) => ({ chain: t.chain, address: normalizeAsset(t.chain, t.address) })).map((t) => [`${t.chain}:${t.address}`, t]));
      for (const key of followed) added.delete(key);
      if (added.size > 0 && followed.size + added.size > MAX_WATCHED_KEPT) return false;
      const add = this.db.prepare("INSERT INTO watchlist (chain, address, position) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM watchlist))");
      for (const t of added.values()) add.run(t.chain, t.address);
      return true;
    });
  }

  unwatch(chain: ChainKey, address: string): void {
    this.db.prepare("DELETE FROM watchlist WHERE chain = ? AND address = ?").run(chain, normalizeAsset(chain, address));
  }
}
