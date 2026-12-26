import { MAX_WATCHED_KEPT, normalizeAsset, type ChainKey, type WatchToken } from "@diversify/shared";
import type { SharesOutstanding } from "../tokens/providers/edgar.ts";
import type { Store } from "./store.ts";

export type TokenRef = Pick<WatchToken, "chain" | "address">;

/** Tokens new to the catalog are looked for this often once every other was asked for (a page showing one comes first anyway). */
const ALL_ASKED_MS = 10 * 60_000;

/** What the market data service keeps besides the tokens' own figures: the owner's watchlist, which tokens are due, and companies' share counts. */
export class MarketStore {
  private readonly store: Store;
  /** Until then no search for tokens never asked for: the last one found the end of them, and it reads the whole catalog. */
  private allAskedUntil = 0;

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

  // ---------- what to refresh first ----------

  /**
   * The catalog's tokens the owner has a stake in: held (bought by a strategy), in a basket (items and their alternatives), followed
   * (the watchlist and favorites). A token may be in several.
   */
  inUse(chains: readonly ChainKey[]): { held: TokenRef[]; baskets: TokenRef[]; followed: TokenRef[] } {
    // From the few wanted addresses to the catalog, never a walk through the whole of it: this runs twice a minute on small machines.
    const of = (wanted: string) =>
      this.db
        .prepare(
          `WITH w AS (${wanted}) SELECT t.chain, t.address FROM w CROSS JOIN json_each(?) c CROSS JOIN tokens t
           ON t.chain = c.value AND t.address = w.address AND (w.chain IS NULL OR w.chain = t.chain) ORDER BY t.chain, t.address`,
        )
        .all(JSON.stringify(chains))
        .map((r) => ({ chain: r.chain as ChainKey, address: String(r.address) }));
    return {
      held: of(
        "SELECT DISTINCT NULL AS chain, asset_out AS address FROM executions WHERE kind IN ('auto_buy','manual_buy') AND status = 'confirmed' AND asset_out IS NOT NULL",
      ),
      baskets: of(
        `SELECT NULL AS chain, json_extract(j.value, '$.token') AS address FROM baskets, json_each(json_extract(baskets.config, '$.items')) j WHERE baskets.removed_at IS NULL
         UNION SELECT NULL, a.value FROM baskets, json_each(json_extract(baskets.config, '$.items')) j, json_each(COALESCE(json_extract(j.value, '$.alternatives'), '[]')) a
           WHERE baskets.removed_at IS NULL`,
      ),
      followed: of("SELECT chain, address FROM watchlist UNION SELECT chain, address FROM tokens WHERE favorite = 1"),
    };
  }

  /** When DexScreener last answered for a token (ms); 0: never. */
  dexCheckedAt(t: TokenRef): number {
    return Number(this.db.prepare("SELECT dex_at FROM market_checks WHERE chain = ? AND address = ?").get(t.chain, t.address)?.dex_at ?? 0);
  }

  /** Tokens DexScreener was not asked for since `before` (ms): the never asked first, then the oldest. */
  dexDue(chains: readonly ChainKey[], before: number, limit: number): TokenRef[] {
    const refs = (sql: string, ...args: (string | number)[]) =>
      this.db
        .prepare(sql)
        .all(JSON.stringify(chains), ...args)
        .map((r) => ({ chain: r.chain as ChainKey, address: String(r.address) }));
    const never =
      Date.now() < this.allAskedUntil
        ? []
        : refs(
            `SELECT chain, address FROM tokens WHERE chain IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM market_checks m WHERE m.chain = tokens.chain AND m.address = tokens.address) LIMIT ?`,
            limit,
          );
    if (never.length === limit) return never;
    if (never.length === 0 && Date.now() >= this.allAskedUntil) this.allAskedUntil = Date.now() + ALL_ASKED_MS;
    return [
      ...never,
      ...refs(
        "SELECT chain, address FROM market_checks WHERE chain IN (SELECT value FROM json_each(?)) AND dex_at <= ? ORDER BY dex_at LIMIT ?",
        before,
        limit - never.length,
      ),
    ];
  }

  // ---------- tokenized stocks ----------

  stockTokens(chains: readonly ChainKey[]): (TokenRef & { symbol: string; ticker: string; provider: string })[] {
    return this.db
      .prepare(
        `SELECT chain, address, symbol, json_extract(stock, '$.ticker') AS ticker, json_extract(stock, '$.provider') AS provider FROM tokens
         WHERE asset_class = 'stock' AND chain IN (SELECT value FROM json_each(?)) ORDER BY chain, address`,
      )
      .all(JSON.stringify(chains))
      .flatMap((r) =>
        r.ticker
          ? [{ chain: r.chain as ChainKey, address: String(r.address), symbol: String(r.symbol), ticker: String(r.ticker), provider: String(r.provider) }]
          : [],
      );
  }

  /** A company's share count as last answered; `shares: null`: it reports none; null: never asked. */
  companyShares(ticker: string): { shares: SharesOutstanding | null } | null {
    const r = this.db.prepare("SELECT shares, as_of FROM company_shares WHERE ticker = ?").get(ticker);
    return r ? { shares: r.shares === null ? null : { shares: Number(r.shares), asOf: String(r.as_of) } } : null;
  }

  /** When each company's share count was last answered (ms), by ticker. */
  companyChecks(): Map<string, number> {
    return new Map(
      this.db
        .prepare("SELECT ticker, checked_at FROM company_shares")
        .all()
        .map((r) => [String(r.ticker), Number(r.checked_at)]),
    );
  }

  setCompanyShares(ticker: string, shares: SharesOutstanding | null): void {
    this.db
      .prepare("INSERT OR REPLACE INTO company_shares (ticker, shares, as_of, checked_at) VALUES (?, ?, ?, ?)")
      .run(ticker, shares?.shares ?? null, shares?.asOf ?? null, Date.now());
  }
}
