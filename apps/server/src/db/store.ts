import { randomUUID } from "node:crypto";
import {
  basketDiffIsEmpty,
  CASH,
  catchUpOf,
  CHAINS,
  DEFAULT_CROSS_CHAIN,
  DEFAULT_KEY_BUYS,
  DEFAULT_HISTORY,
  DEFAULT_RECLAIM_RENT,
  DEFAULT_KEY_SENDS,
  DEFAULT_PRICING_POLICY,
  eventCategory,
  type EventCategory,
  defaultSources,
  diffBasket,
  mergeSources,
  normalizeAsset,
  rebalanceOf,
  marketFigures,
  MarketQuote,
  readableTokenName,
  stockRulesWithPolicy,
  tradabilitySummary,
  type Basket,
  type BasketChange,
  type BasketInput,
  type BridgeState,
  ChainKey,
  defaultTokenSort,
  TrustTier,
  type DeliveryMode,
  type DeliveryPolicy,
  type Deposit,
  type EventEntry,
  type Execution,
  type ExecutionStatus,
  type Settings,
  type StockInfo,
  type Strategy,
  DEFAULT_LANE_TRANSFERS,
  type StrategyInput,
  type Token,
  type TokenMarket,
  type TokenQuery,
  type TokenRisk,
  type Tradability,
  type TradabilitySummary,
  type Wallet,
  executionErrorCode,
  LimitHit,
  SwapFailure,
  redactSecrets,
  sameShare,
  shareTicker,
  OWNER_PICKED_COINGECKO_ID,
} from "@diversify/shared";
import type { FeeLevel, SignedTx } from "../chains/types.ts";
import { dropOtherLaneSets, dropStaleLaneApprovals } from "./bridge-store.ts";
import { noteHdIndex, openLease, releaseLeases } from "./lease-store.ts";
import { type Db, tx } from "./db.ts";
import { HttpError } from "../lib/http-error.ts";
import { ASSET_GROUP_KEY, searchOrderBy, sortValueSql, tokenOrderBy } from "../tokens/order.ts";
import { exactAddress, heldSql, matchFilterSql, matchTierSql, stablecoinCondition, trustedCondition, trustTierSql, type SqlPart } from "../tokens/search.ts";

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const json = <T>(v: unknown, fallback: T): T => (typeof v === "string" && v ? (JSON.parse(v) as T) : fallback);
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/**
 * What a credit's `reserved_for_lane` becomes when its lane leaves the strategy ("released:bsc"): the money is spendable where it
 * sits, but the column is not set back to NULL, because the guard against crediting a part of a deposit twice is unique on (deposit,
 * strategy, lane) and the deposit's own part already holds the NULL slot. A reader that looks for a chain never matches it.
 */
export const RELEASED_LANE = "released:";
/**
 * What `reserved_for_lane` holds besides a chain: `cash`, the part of a deposit that stays on the wallet it landed on as the
 * strategy's stablecoin share. No lane spends it and none is owed it: the scheduler of that wallet's lane books it as cash kept.
 * Like a chain, it is a slot of the guard against crediting a part of a deposit twice.
 */
export type LaneReservation = ChainKey | typeof CASH;
const owedLane = (v: unknown): LaneReservation | null => {
  const lane = str(v);
  return lane === null || lane.startsWith(RELEASED_LANE) ? null : (lane as LaneReservation);
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/**
 * SQL: lets a query for all of a wallet's trades use the index on them. The queries for its open trades leave it out: without statistics
 * the planner would take that index for them too, and read everything the wallet ever did instead of the few that are open.
 */
export const OF_WALLET = "created_at > ''";
/** How much there is in all. The page carries the count (`total_rows`); a page past the end has no row to carry it. */
const totalOf = (page: Row[], offset: number, count: () => number) => (page.length ? Number(page[0]?.total_rows) : offset === 0 ? 0 : count());
/** Tag of tokens at CoinGecko's canonical contract that rank in the top list. */
const TOP_TAG = "top1000";
/** SQL: an execution that is not a conversion (engine/conversion.ts): its money is bought and counted when the stock is. */
export const NOT_CONVERSION = "json_extract(params, '$.convertFor') IS NULL";
/** SQL: turned back into dollars by hand, a sale and not a purchase (engine/portfolio.ts, `sale`). ?1: the stablecoins, a JSON list of `chain:address`. */
export const SOLD_BY_HAND = "kind = 'manual_buy' AND chain || ':' || asset_out IN (SELECT value FROM json_each(?1))";
/**
 * SQL: the confirmed buys, read from an index that holds every column the portfolio needs. In the table `fee_usd` lies behind the
 * quote and the transactions, so each row there costs several pages. The index is named because without statistics the planner takes the
 * one on status, and the query must repeat both conditions word for word: the index holds only the rows that meet them.
 */
export const CONFIRMED_BUYS = `executions INDEXED BY executions_bought
  WHERE status = 'confirmed' AND kind IN ('auto_buy','manual_buy')`;
/** SQL: when a confirmed buy went through, the day it counts on everywhere. Before migration 35 only the time it was planned was kept. */
export const BOUGHT_AT = "COALESCE(confirmed_at, created_at)";
/** SQL: of those, the ones that bought something: what the portfolio is made of. */
export const PURCHASES = `${CONFIRMED_BUYS} AND asset_out IS NOT NULL AND ${NOT_CONVERSION}`;

// ---------------- settings ----------------

export function defaultSettings(): Omit<Settings, "liveAllowedByEnv"> {
  const keys = Object.keys(CHAINS) as ChainKey[];
  return {
    tradingMode: "paper",
    killSwitch: false,
    gasReserve: Object.fromEntries(keys.map((k) => [k, CHAINS[k].defaultGasReserve])),
    confirmations: Object.fromEntries(keys.map((k) => [k, CHAINS[k].defaultConfirmations])),
    marketData: { dexscreener: true, tokenLists: true },
    maxDepositAgeSec: 86_400,
    globalMaxTradeUsd: null,
    globalDailyCapUsd: null,
    defaultPricingPolicy: DEFAULT_PRICING_POLICY,
    gasTopUp: { enabled: true, refillMultiple: 3 },
    crossChain: { ...DEFAULT_CROSS_CHAIN },
    keySends: { ...DEFAULT_KEY_SENDS },
    keyBuys: { ...DEFAULT_KEY_BUYS },
    reclaimRent: { ...DEFAULT_RECLAIM_RENT },
    history: { ...DEFAULT_HISTORY },
    venues: {
      jupiterOrder: { enabled: false, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
      kyberswap: { enabled: false, minAdvantageBps: 50 },
    },
    sources: defaultSources(),
  };
}

/** Reserves that were saved while they equalled the old, too-large defaults follow the new defaults instead. */
const OLD_DEFAULT_RESERVES: Partial<Record<ChainKey, string>> = { ethereum: "5000000000000000", bsc: "5000000000000000", solana: "20000000" };
function withoutOldDefaults(stored: Partial<Record<ChainKey, string>> | undefined): Partial<Record<ChainKey, string>> {
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([k, v]) => OLD_DEFAULT_RESERVES[k as ChainKey] !== v));
}

/** Confirmations saved while they equalled the old, too-shallow defaults (a short reorg could undo a credited deposit) follow the new defaults. */
const OLD_DEFAULT_CONFIRMATIONS: Partial<Record<ChainKey, number>> = { ethereum: 3, bsc: 5 };
function withoutOldConfirmations(stored: Partial<Record<ChainKey, number>> | undefined): Partial<Record<ChainKey, number>> {
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([k, v]) => OLD_DEFAULT_CONFIRMATIONS[k as ChainKey] !== v));
}

export class Store {
  readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  transaction<T>(fn: () => T): T {
    return tx(this.db, fn);
  }

  getKv<T>(key: string): T | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return row ? (JSON.parse(String(row.value)) as T) : null;
  }
  setKv(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  getSettings(): Omit<Settings, "liveAllowedByEnv"> {
    const stored = this.getKv<Partial<Settings>>("settings") ?? {};
    const defaults = defaultSettings();
    return {
      ...defaults,
      ...stored,
      gasReserve: { ...defaults.gasReserve, ...withoutOldDefaults(stored.gasReserve) },
      confirmations: { ...defaults.confirmations, ...withoutOldConfirmations(stored.confirmations) },
      marketData: { ...defaults.marketData, ...stored.marketData },
      // Saved before automatic lane transfers existed: that switch was off then, and only migration v22 (which writes it) turns it on.
      crossChain: {
        ...defaults.crossChain,
        ...(stored.crossChain && stored.crossChain.autoLanes === undefined ? { autoLanes: false } : {}),
        ...stored.crossChain,
      },
      venues: {
        jupiterOrder: { ...defaults.venues.jupiterOrder, ...stored.venues?.jupiterOrder },
        uniswapApi: { ...defaults.venues.uniswapApi, ...stored.venues?.uniswapApi },
        kyberswap: { ...defaults.venues.kyberswap, ...stored.venues?.kyberswap },
      },
      sources: mergeSources(stored.sources),
    };
  }
  updateSettings(patch: Partial<Settings>): Omit<Settings, "liveAllowedByEnv"> {
    const next = { ...this.getSettings(), ...patch };
    this.setKv("settings", next);
    if (patch.crossChain) dropStaleLaneApprovals(this, next.crossChain);
    return next;
  }

  // ---------------- wallets ----------------
  // A removed wallet, strategy or basket keeps its row for the history (ADR 0029): list…/get… never return it, …Record(s) do.

  listWallets(): WalletRow[] {
    return (this.db.prepare("SELECT * FROM wallets WHERE removed_at IS NULL ORDER BY created_at").all() as Row[]).map(walletRow);
  }
  getWallet(id: string): WalletRow | null {
    const row = this.db.prepare("SELECT * FROM wallets WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return row ? walletRow(row) : null;
  }
  /** For the history alone: every wallet there is or was. Nothing that reads a chain, signs or credits may use it. */
  walletRecords(): WalletRow[] {
    return (this.db.prepare("SELECT * FROM wallets ORDER BY removed_at IS NOT NULL, created_at").all() as Row[]).map(walletRow);
  }
  /** The wallet, removed or not, for the history that names it. */
  walletRecord(id: string): WalletRow | null {
    const row = this.db.prepare("SELECT * FROM wallets WHERE id = ?").get(id) as Row | undefined;
    return row ? walletRow(row) : null;
  }
  /** The id a wallet with this address must get, since its key is sealed under it: its own again when it was removed (insertWallet), else `wanted` if free. */
  idForAddress(chain: ChainKey, address: string, wanted: string = randomUUID()): string {
    const row = this.db.prepare("SELECT id FROM wallets WHERE chain = ? AND address = ? AND removed_at IS NOT NULL").get(chain, address) as Row | undefined;
    if (row) return String(row.id);
    return this.walletRecord(wanted) ? randomUUID() : wanted;
  }
  /** Adds a wallet. One that was removed comes back with its history when it has its former id (idForAddress). */
  insertWallet(w: {
    id: string;
    chain: ChainKey;
    address: string;
    label: string;
    role: Wallet["role"];
    secret: Uint8Array | null;
    keySource?: Wallet["keySource"];
    derivationPath?: string | null;
    hdIndex?: number | null;
  }): WalletRow {
    const keySource = w.keySource ?? (w.secret ? "standalone" : "watch");
    const added = this.db
      .prepare(
        `INSERT INTO wallets (id, chain, address, label, role, secret, enabled, created_at, key_source, derivation_path, hd_index) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET label = excluded.label, role = excluded.role, secret = excluded.secret, enabled = 1, key_source = excluded.key_source,
           derivation_path = excluded.derivation_path, hd_index = excluded.hd_index, removed_at = NULL
         WHERE removed_at IS NOT NULL AND chain = excluded.chain AND address = excluded.address`,
      )
      .run(w.id, w.chain, w.address, w.label, w.role, w.secret, now(), keySource, w.derivationPath ?? null, w.hdIndex ?? null);
    if (added.changes === 0) throw new Error(`Wallet ${w.id} exists already`);
    if (w.hdIndex !== null && w.hdIndex !== undefined) noteHdIndex(this.db, w.chain, w.hdIndex);
    return this.getWallet(w.id)!;
  }
  /** Replaces a wallet's sealed secret (master password change, restore). */
  setWalletSecret(id: string, secret: Uint8Array | null): void {
    this.db.prepare("UPDATE wallets SET secret = ? WHERE id = ?").run(secret, id);
  }
  updateWallet(id: string, patch: { label?: string; enabled?: boolean }): void {
    if (patch.label !== undefined) this.db.prepare("UPDATE wallets SET label = ? WHERE id = ?").run(patch.label, id);
    if (patch.enabled !== undefined) this.db.prepare("UPDATE wallets SET enabled = ? WHERE id = ?").run(patch.enabled ? 1 : 0, id);
  }
  /** Takes the wallet out of use and erases its sealed key for good; its row and history stay. Its scan starts anew if it is ever added again. */
  removeWallet(id: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE wallets SET removed_at = ?, secret = NULL, vault = NULL WHERE id = ? AND removed_at IS NULL").run(now(), id);
      this.db.prepare("DELETE FROM cursors WHERE wallet_id = ?").run(id);
      this.db.prepare("DELETE FROM settings WHERE key = ?").run(`probe:${id}`);
    });
  }

  getCursor(walletId: string): string | null {
    const row = this.db.prepare("SELECT cursor FROM cursors WHERE wallet_id = ?").get(walletId) as Row | undefined;
    return row ? String(row.cursor) : null;
  }
  setCursor(walletId: string, cursor: string): void {
    this.db
      .prepare(
        "INSERT INTO cursors (wallet_id, cursor, updated_at) VALUES (?, ?, ?) ON CONFLICT(wallet_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at",
      )
      .run(walletId, cursor, now());
  }

  // ---------------- tokens ----------------

  upsertTokenSeed(t: {
    chain: ChainKey;
    address: string;
    symbol: string;
    name: string;
    decimals: number;
    logoUrl: string | null;
    source: string;
    verified: boolean;
    tags: string[];
  }): boolean {
    const existing = this.db.prepare("SELECT sources, tags, verified FROM tokens WHERE chain = ? AND address = ?").get(t.chain, t.address) as Row | undefined;
    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO tokens (chain, address, symbol, name, decimals, logo_url, sources, verified, tags, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(t.chain, t.address, t.symbol, t.name, t.decimals, t.logoUrl, JSON.stringify([t.source]), t.verified ? 1 : 0, JSON.stringify(t.tags), now());
      if (t.logoUrl) this.setTokenLogo(t.chain, t.address, t.source, t.logoUrl);
      return true;
    }
    if (t.logoUrl) this.setTokenLogo(t.chain, t.address, t.source, t.logoUrl);
    const sources = new Set(json<string[]>(existing.sources, []));
    sources.add(t.source);
    const tags = new Set([...json<string[]>(existing.tags, []), ...t.tags]);
    this.db
      .prepare("UPDATE tokens SET sources = ?, tags = ?, verified = ?, logo_url = COALESCE(logo_url, ?), updated_at = ? WHERE chain = ? AND address = ?")
      .run(JSON.stringify([...sources]), JSON.stringify([...tags]), existing.verified || t.verified ? 1 : 0, t.logoUrl, now(), t.chain, t.address);
    return false;
  }
  /** Only for a token's own issuer, at its own address. */
  renameToken(chain: ChainKey, address: string, symbol: string, name: string): void {
    this.db.prepare("UPDATE tokens SET symbol = ?, name = ?, updated_at = ? WHERE chain = ? AND address = ?").run(symbol, name, now(), chain, address);
  }
  /** Only for decimals read on chain: amounts are stored raw, so this changes how they are counted, not what is held. */
  setTokenDecimals(chain: ChainKey, address: string, decimals: number): void {
    this.db.prepare("UPDATE tokens SET decimals = ?, updated_at = ? WHERE chain = ? AND address = ?").run(decimals, now(), chain, address);
  }
  /** The logo URL one source (a list, an issuer's API, CoinGecko) gives for a token; a later sync of the same source replaces it. */
  setTokenLogo(chain: ChainKey, address: string, source: string, url: string): void {
    this.db
      .prepare("INSERT INTO token_logos (chain, address, source, url) VALUES (?, ?, ?, ?) ON CONFLICT(chain, address, source) DO UPDATE SET url = excluded.url")
      .run(chain, address, source, url);
  }
  /** Every logo URL known for a token, by source. Which one to trust first is the icon resolver's call. */
  tokenLogos(chain: ChainKey, address: string): { source: string; url: string }[] {
    return (this.db.prepare("SELECT source, url FROM token_logos WHERE chain = ? AND address = ?").all(chain, address) as Row[]).map((r) => ({
      source: String(r.source),
      url: String(r.url),
    }));
  }
  /**
   * The same asset deployed on other chains, identified by what is not forgeable by a look-alike: the CoinGecko id (set on a
   * canonical contract only) or, for a tokenized stock, the issuer plus the share (sameShare; set from the issuer's own list).
   * Never the symbol: any token can be called USDC.
   */
  sameAssetElsewhere(token: Pick<Token, "chain" | "address" | "symbol" | "stock">): { chain: ChainKey; address: string }[] {
    const coins = this.db
      .prepare(
        `SELECT chain, address FROM tokens
         WHERE NOT (chain = ?1 AND address = ?2)
           AND coingecko_id IS NOT NULL AND coingecko_id = (SELECT coingecko_id FROM tokens WHERE chain = ?1 AND address = ?2)`,
      )
      .all(token.chain, token.address) as Row[];
    const shares = this.sameShare(token).filter((t) => t.stock?.provider === token.stock?.provider);
    const found = new Map<string, { chain: ChainKey; address: string }>();
    for (const t of [...coins.map((r) => ({ chain: r.chain as ChainKey, address: String(r.address) })), ...shares]) {
      if (t.chain !== token.chain || t.address !== token.address) found.set(`${t.chain} ${t.address}`, { chain: t.chain, address: t.address });
    }
    return [...found.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, t]) => t);
  }
  /** Every tokenized-stock token of the catalog. */
  stockTokens(): Token[] {
    return (this.db.prepare("SELECT * FROM tokens WHERE asset_class = 'stock' ORDER BY chain, address").all() as Row[]).map(tokenRow);
  }
  /** Part of `stockTokens`, for a reader that lets others in between: `limit` of them after `at` in the same order. */
  stockTokensAfter(at: { chain: string; address: string }, limit: number): Token[] {
    const rows = this.db
      .prepare("SELECT * FROM tokens WHERE asset_class = 'stock' AND (chain, address) > (?, ?) ORDER BY chain, address LIMIT ?")
      .all(at.chain, at.address, limit);
    return (rows as Row[]).map(tokenRow);
  }
  /** The coins CoinGecko ranks and matched to this very contract, by rank. */
  rankedCoins(): Token[] {
    const rows = this.db.prepare("SELECT * FROM tokens WHERE asset_class = 'crypto' AND mcap_rank IS NOT NULL ORDER BY mcap_rank, chain, address").all();
    return (rows as Row[]).map(tokenRow);
  }
  /** Every issuer's token of the share this token stands for, itself included, deepest pool first (shared sameShare: never by ticker alone). */
  sameShare(token: Pick<Token, "symbol" | "stock">, chain: ChainKey | null = null): Token[] {
    if (!token.stock) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM tokens
         WHERE asset_class = 'stock' AND (?1 IS NULL OR chain = ?1)
           AND (upper(json_extract(stock, '$.ticker')) IN (upper(?2), ?3) OR (?4 IS NOT NULL AND json_extract(stock, '$.underlyingIsin') = ?4))
         ORDER BY liquidity_usd IS NULL, liquidity_usd DESC, address`,
      )
      .all(chain, token.stock.ticker, shareTicker(token), token.stock.underlyingIsin ?? null) as Row[];
    return rows.map(tokenRow).filter((t) => sameShare(token, t));
  }
  setTokenMarket(chain: ChainKey, address: string, m: TokenMarket): void {
    this.transaction(() => {
      this.db
        .prepare("UPDATE tokens SET market = ?, liquidity_usd = ?, market_checked_at = ?, updated_at = ? WHERE chain = ? AND address = ?")
        .run(JSON.stringify(m), m.liquidityUsd, now(), now(), chain, address);
      this.writeFigureColumns(chain, address);
    });
  }
  /**
   * Writes each asset's quote to every token that carries its CoinGecko id, on every chain (a bridged copy CoinGecko lists under the
   * asset included: it is the same asset, and the panel says so). Returns how many tokens got one.
   */
  setAssetQuotes(quotes: ReadonlyMap<string, MarketQuote>): number {
    return this.transaction(() => {
      // A tokenized stock's figures are its share's, never a coin's (a CoinGecko listing of the token is not the company).
      const rows = this.db.prepare("SELECT chain, address FROM tokens WHERE coingecko_id = ? AND asset_class != 'stock'");
      const write = this.db.prepare("UPDATE tokens SET quote = ?, market_checked_at = ? WHERE chain = ? AND address = ?");
      let written = 0;
      for (const [id, quote] of quotes) {
        for (const r of rows.all(id) as Row[]) {
          write.run(JSON.stringify(quote), now(), String(r.chain), String(r.address));
          this.writeFigureColumns(r.chain as ChainKey, String(r.address));
          written++;
        }
      }
      return written;
    });
  }
  /** A share's price (and its company's market cap) to its tokens: every issuer's, on every chain. */
  setShareQuote(tokens: readonly { chain: ChainKey; address: string }[], quote: MarketQuote): void {
    this.transaction(() => {
      const write = this.db.prepare("UPDATE tokens SET quote = ? WHERE chain = ? AND address = ? AND asset_class = 'stock'");
      for (const { chain, address } of tokens) if (write.run(JSON.stringify(quote), chain, address).changes > 0) this.writeFigureColumns(chain, address);
    });
  }
  /**
   * One token's own quotes, from a source that priced it on its chain. Never in place of a quote for the asset (CoinGecko's, a share's
   * price): that one has more figures, and its own refresh keeps it.
   */
  setTokenQuotes(quotes: readonly { chain: ChainKey; address: string; quote: MarketQuote }[]): void {
    this.transaction(() => {
      const write = this.db.prepare(
        "UPDATE tokens SET quote = ? WHERE chain = ? AND address = ? AND (quote IS NULL OR json_extract(quote, '$.scope') != 'asset')",
      );
      for (const { chain, address, quote } of quotes) if (write.run(JSON.stringify(quote), chain, address).changes > 0) this.writeFigureColumns(chain, address);
    });
  }
  /** Records that DexScreener was asked for these tokens now, found or not ("no source" vs "not asked yet"). */
  markMarketChecked(chain: ChainKey, addresses: readonly string[]): void {
    this.transaction(() => {
      const mark = this.db.prepare("UPDATE tokens SET market_checked_at = ? WHERE chain = ? AND address = ?");
      const dex = this.db.prepare(
        "INSERT INTO market_checks (chain, address, dex_at) VALUES (?, ?, ?) ON CONFLICT (chain, address) DO UPDATE SET dex_at = excluded.dex_at",
      );
      for (const a of addresses) if (mark.run(now(), chain, a).changes > 0) dex.run(chain, a, Date.now());
    });
  }
  /** The sort columns hold what the panel shows (marketFigures), so a list sorts by the numbers it displays. */
  private writeFigureColumns(chain: ChainKey, address: string): void {
    const t = this.getToken(chain, address);
    if (!t) return;
    const f = marketFigures(t);
    this.db
      .prepare("UPDATE tokens SET price_usd = ?, volume24h_usd = ?, market_cap_usd = ?, change24h = ? WHERE chain = ? AND address = ?")
      .run(f.price.value, f.volume.value, f.marketCap.value, f.change.value, chain, address);
  }
  /** Marks a token as a tokenized stock (or updates its stock details: halt flag, multiplier, reference price). */
  setTokenStock(chain: ChainKey, address: string, stock: StockInfo): void {
    this.transaction(() => {
      this.db.prepare("UPDATE tokens SET asset_class = 'stock', stock = ? WHERE chain = ? AND address = ?").run(JSON.stringify(stock), chain, address);
      // What a stock shows differs (no pool market cap, the share's price first): the sort columns follow.
      this.writeFigureColumns(chain, address);
    });
  }
  /**
   * Replaces the market-cap ranking: every old rank is cleared first (a token that dropped out loses
   * it), then each listed token that exists in the catalog gets its rank, CoinGecko id, the "top1000"
   * tag and verified. Unknown addresses are ignored: a rank only ever lands on the exact contract given.
   * A token of an issuer the owner picks (ADR 0027) gets its id and nothing else: it is no coin, so no reader finds it ranked.
   * Returns how many tokens are ranked afterwards.
   */
  setTokenRanks(ranks: readonly { chain: ChainKey; address: string; rank: number; coingeckoId: string; logoUrl?: string | null }[]): number {
    return this.transaction(() => {
      // Each token's id before, so one that leaves its asset (or moves to another) drops the asset's quote below.
      const before = new Map<string, string | null>();
      const clear = this.db.prepare("UPDATE tokens SET mcap_rank = NULL, coingecko_id = NULL, tags = ? WHERE chain = ? AND address = ?");
      for (const r of this.db
        .prepare("SELECT chain, address, tags, coingecko_id FROM tokens WHERE mcap_rank IS NOT NULL OR quote IS NOT NULL")
        .all() as Row[]) {
        before.set(`${r.chain}:${r.address}`, str(r.coingecko_id));
        clear.run(JSON.stringify(json<string[]>(r.tags, []).filter((tag) => tag !== TOP_TAG)), String(r.chain), String(r.address));
      }
      const find = this.db.prepare("SELECT sources, tags FROM tokens WHERE chain = ? AND address = ?");
      const mark = this.db.prepare("UPDATE tokens SET mcap_rank = ?, coingecko_id = ?, verified = 1, sources = ?, tags = ? WHERE chain = ? AND address = ?");
      const known = this.db.prepare("UPDATE tokens SET coingecko_id = ? WHERE chain = ? AND address = ?");
      let ranked = 0;
      for (const r of ranks) {
        const row = find.get(r.chain, r.address) as Row | undefined;
        if (!row) continue;
        if (OWNER_PICKED_COINGECKO_ID.test(r.coingeckoId)) {
          known.run(r.coingeckoId, r.chain, r.address);
          continue;
        }
        const sources = new Set([...json<string[]>(row.sources, []), "coingecko"]);
        const tags = new Set([...json<string[]>(row.tags, []), TOP_TAG]);
        mark.run(r.rank, r.coingeckoId, JSON.stringify([...sources]), JSON.stringify([...tags]), r.chain, r.address);
        if (r.logoUrl) this.setTokenLogo(r.chain, r.address, "coingecko", r.logoUrl);
        ranked++;
      }
      const dropQuote = this.db.prepare("UPDATE tokens SET quote = NULL WHERE chain = ? AND address = ? AND json_extract(quote, '$.source') = 'coingecko'");
      for (const [key, id] of before) {
        const i = key.indexOf(":");
        const [chain, address] = [key.slice(0, i) as ChainKey, key.slice(i + 1)];
        const now = this.db.prepare("SELECT coingecko_id FROM tokens WHERE chain = ? AND address = ?").get(chain, address) as Row | undefined;
        if (id === null || str(now?.coingecko_id) !== id) {
          if (dropQuote.run(chain, address).changes > 0) this.writeFigureColumns(chain, address);
        }
      }
      return ranked;
    });
  }
  /** How many contracts carry a CoinGecko rank on one chain. */
  countRanked(chain: ChainKey): number {
    return Number((this.db.prepare("SELECT COUNT(*) c FROM tokens WHERE chain = ? AND mcap_rank IS NOT NULL").get(chain) as Row).c);
  }
  /** Addresses of the catalog's tokens on one chain, for telling which ranked tokens still need adding. */
  tokenAddresses(chain: ChainKey): Set<string> {
    return new Set((this.db.prepare("SELECT address FROM tokens WHERE chain = ?").all(chain) as Row[]).map((r) => String(r.address)));
  }
  setTokenRisk(chain: ChainKey, address: string, r: TokenRisk): void {
    this.db
      .prepare("UPDATE tokens SET risk = ?, risk_level = ?, updated_at = ? WHERE chain = ? AND address = ?")
      .run(JSON.stringify(r), r.level, now(), chain, address);
  }
  patchToken(chain: ChainKey, address: string, p: { favorite?: boolean; tags?: string[] }): void {
    if (p.favorite !== undefined) this.db.prepare("UPDATE tokens SET favorite = ? WHERE chain = ? AND address = ?").run(p.favorite ? 1 : 0, chain, address);
    if (p.tags !== undefined) this.db.prepare("UPDATE tokens SET tags = ? WHERE chain = ? AND address = ?").run(JSON.stringify(p.tags), chain, address);
  }
  getToken(chain: ChainKey, address: string): Token | null {
    const row = this.db.prepare("SELECT * FROM tokens WHERE chain = ? AND address = ?").get(chain, address) as Row | undefined;
    return row ? tokenRow(row) : null;
  }
  countTokens(chain: ChainKey): number {
    return Number((this.db.prepare("SELECT COUNT(*) c FROM tokens WHERE chain = ?").get(chain) as Row).c);
  }
  /**
   * One page of the catalog. A search ranks its matches (docs/design/token-search.md; mirrored by orderTokens in
   * packages/shared/src/token-rank.ts) and leaves out unverified tokens unless asked (`unverified`) or named by exact address. With
   * `trusted` and a search, `hidden` says how many more tokens match outside the trusted universe.
   */
  queryTokens(q: TokenQuery): { items: Token[]; total: number; hidden?: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const text = q.q?.trim() ?? "";
    const sort = q.sort ?? defaultTokenSort(text);
    if (q.chain) where.push("chain = ?"), args.push(q.chain);
    if (q.mainnet) {
      const mainnets = ChainKey.options.filter((c) => !CHAINS[c].testnet);
      // +chain: nearly the whole catalog, faster read as it lies than chain by chain through an index.
      where.push(`+chain IN (${mainnets.map(() => "?").join(",")})`), args.push(...mainnets);
    }
    // Computed per token below, so filtered on the outside; everything else narrows the rows before they are scored.
    const outer: string[] = [];
    const outerArgs: (string | number)[] = [];
    if (text) {
      const prefilter = matchFilterSql(text);
      where.push(prefilter.sql), args.push(...prefilter.args);
      outer.push("match_tier IS NOT NULL");
      if (!q.unverified) outer.push(`(trust_tier < ${TrustTier.unverified} OR address = ?)`), outerArgs.push(exactAddress(text));
    }
    if (q.verified) where.push("verified = 1");
    if (q.favorite) where.push("favorite = 1");
    if (q.minLiquidityUsd !== undefined) where.push("liquidity_usd >= ?"), args.push(q.minLiquidityUsd);
    if (q.minVolume24hUsd !== undefined) where.push("volume24h_usd >= ?"), args.push(q.minVolume24hUsd);
    if (q.maxRisk) {
      const allowed = { low: ["low"], medium: ["low", "medium"], high: ["low", "medium", "high"] }[q.maxRisk];
      where.push(`risk_level IN (${allowed.map(() => "?").join(",")})`);
      args.push(...allowed);
    }
    if (q.tag) where.push("EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = ?)"), args.push(q.tag);
    if (q.assetClass) where.push("asset_class = ?"), args.push(q.assetClass);
    if (q.issuer) where.push("(asset_class = 'stock' AND json_extract(stock, '$.provider') = ?)"), args.push(q.issuer);
    const assessed = this.assessedFilter(q);
    if (assessed) where.push(assessed.sql), args.push(...assessed.args);
    if (q.stablecoin) {
      const stable = stablecoinCondition(q.chain);
      where.push(stable.sql), args.push(...stable.args);
    }
    // Every token with what the search order reads: how it matches, who vouches for it, whether the caller holds it.
    const tier = text ? matchTierSql(text) : { sql: "0", args: [] };
    const trust = text ? trustTierSql() : { sql: "0", args: [] };
    const held = text ? heldSql(q.held) : { sql: "1", args: [] };
    const grouped = Boolean(text) || q.relevance;
    // The order is worked out over narrow rows (keys only) and the page's tokens read afterwards: sorting whole rows, market data
    // and all, was most of a page's time.
    const columns = `chain, address, symbol, liquidity_usd, mcap_rank, coingecko_id, asset_class, stock, ${sortValueSql(sort)} AS sort_value${grouped ? `, ${ASSET_GROUP_KEY} AS group_key` : ""}`;
    // Materialized: a flattened subquery would work out each tier again wherever the order and the filters name it.
    const scored = {
      sql: `(SELECT ${columns}, ${tier.sql} AS match_tier, ${trust.sql} AS trust_tier, ${held.sql} AS held FROM tokens AS t ${where.length ? `WHERE ${where.join(" AND ")}` : ""})`,
      args: [...tier.args, ...trust.args, ...held.args, ...args],
    };
    const from = (conds: string[]) => `FROM t ${conds.length ? `WHERE ${conds.join(" AND ")}` : ""}`;
    const withScored = `WITH t AS MATERIALIZED ${scored.sql}`;
    const count = (conds: string[], values: (string | number)[]) =>
      Number((this.db.prepare(`${withScored} SELECT COUNT(*) c ${from(conds)}`).get(...scored.args, ...values) as Row).c);
    const all = { where: [...outer], args: [...outerArgs] };
    const trusted = trustedCondition();
    if (q.trusted) outer.push(trusted.sql), outerArgs.push(...trusted.args);
    if (q.untrusted) outer.push(`NOT ${trusted.sql}`), outerArgs.push(...trusted.args);
    const sql = grouped
      ? // Each asset's tokens follow the first of them, which keeps its place in the order.
        `${withScored} SELECT tokens.*, r.total_rows FROM (
           SELECT chain, address, pos, total_rows, MIN(pos) OVER (PARTITION BY group_key) AS group_pos FROM (
             SELECT chain, address, group_key, COUNT(*) OVER () AS total_rows,
               ROW_NUMBER() OVER (ORDER BY ${text ? searchOrderBy(sort, q.dir, "sort_value") : tokenOrderBy(sort, q.dir, "sort_value")}) AS pos
             ${from(outer)}
           ) ORDER BY group_pos, pos LIMIT ? OFFSET ?
         ) AS r JOIN tokens ON tokens.chain = r.chain AND tokens.address = r.address ORDER BY r.group_pos, r.pos`
      : `${withScored} SELECT tokens.*, r.total_rows FROM (
           SELECT chain AS on_chain, address AS at_address, COUNT(*) OVER () AS total_rows ${from(outer)}
           ORDER BY ${tokenOrderBy(sort, q.dir, "sort_value")} LIMIT ? OFFSET ?
         ) AS r JOIN tokens ON tokens.chain = r.on_chain AND tokens.address = r.at_address ORDER BY ${tokenOrderBy(sort, q.dir)}`;
    const rows = this.db.prepare(sql).all(...scored.args, ...outerArgs, q.limit, q.offset) as Row[];
    const total = totalOf(rows, q.offset, () => count(outer, outerArgs));
    const page = { items: rows.map(tokenRow), total };
    return q.trusted && !q.untrusted && text ? { ...page, hidden: count(all.where, all.args) - total } : page;
  }
  /**
   * The last tradability assessment of each token, as the catalog's availability filters and rows read it. A token not in the
   * result was never assessed (the key is `chain:address`).
   */
  tradabilitySummaries(tokens: readonly Pick<Token, "chain" | "address">[]): Record<string, TradabilitySummary> {
    const keys = tokens.map((t) => `${t.chain}:${t.address}`);
    const rows = this.db
      .prepare("SELECT key, value FROM settings WHERE key IN (SELECT 'tradability:' || value FROM json_each(?))")
      .all(JSON.stringify(keys)) as Row[];
    const stored = new Map(rows.map((r) => [String(r.key).slice("tradability:".length), String(r.value)]));
    const out: Record<string, TradabilitySummary> = {};
    for (const key of keys) {
      const value = stored.get(key);
      const summary = value === undefined ? null : tradabilitySummary(JSON.parse(value) as Tradability);
      if (summary) out[key] = summary;
    }
    return out;
  }

  /**
   * The availability filters of a token query as one condition over `chain:address`: the tokens whose last assessment says what was
   * asked, or (tradingStatus not_checked) the ones with none. Assessments are read from the settings they are kept in; only
   * tokens that have one can match a positive filter, so the list passed on is as long as the assessed tokens at most.
   */
  private assessedFilter(q: TokenQuery): SqlPart | null {
    const wantsStatus = q.tradingStatus !== undefined && q.tradingStatus !== "not_checked";
    const narrows = q.availableToBuy || q.availableToSell || q.availableForUsd !== undefined || wantsStatus;
    if (!narrows && q.tradingStatus !== "not_checked") return null;
    const key = "(t.chain || ':' || t.address)";
    const all: [string, TradabilitySummary][] = [];
    for (const r of this.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'tradability:%'").all() as Row[]) {
      try {
        const summary = tradabilitySummary(JSON.parse(String(r.value)) as Tradability);
        if (summary) all.push([String(r.key).slice("tradability:".length), summary]);
      } catch {
        // An unreadable record counts as never assessed.
      }
    }
    if (q.tradingStatus === "not_checked") {
      // Not assessed is not any assessed state: combined with one it matches nothing.
      if (narrows) return { sql: "0", args: [] };
      return { sql: `${key} NOT IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(all.map(([k]) => k))] };
    }
    const matching = all.filter(
      ([, s]) =>
        (!q.availableToBuy || s.canBuy) &&
        (!q.availableToSell || s.canSell) &&
        (q.availableForUsd === undefined ||
          (s.fromUsd !== null && s.maxTradableUsd !== null && s.fromUsd <= q.availableForUsd && q.availableForUsd <= s.maxTradableUsd)) &&
        (!wantsStatus || s.status === q.tradingStatus),
    );
    return { sql: `${key} IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(matching.map(([k]) => k))] };
  }

  // ---------------- strategies ----------------

  listStrategies(): StrategyRow[] {
    return (this.db.prepare("SELECT * FROM strategies WHERE removed_at IS NULL ORDER BY created_at").all() as Row[]).map(strategyRow);
  }
  /** For the history alone: every strategy there is or was, except those whose history was erased. */
  strategyRecords(): StrategyRow[] {
    return (this.db.prepare("SELECT * FROM strategies WHERE removed_at IS NULL OR name != '' ORDER BY created_at").all() as Row[]).map(strategyRow);
  }
  /** The owner's per-strategy switch for lane transfers (ADR 0005); false when there is no such strategy. */
  setLaneTransfers(id: string, on: boolean): boolean {
    return this.db.prepare("UPDATE strategies SET lane_transfers = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, new Date().toISOString(), id).changes > 0;
  }
  getStrategy(id: string): StrategyRow | null {
    const row = this.db.prepare("SELECT * FROM strategies WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return row ? strategyRow(row) : null;
  }
  /** The strategy, removed or not, for the history that names it; null when its history was erased. */
  strategyRecord(id: string): StrategyRow | null {
    const row = this.db.prepare("SELECT * FROM strategies WHERE id = ? AND (removed_at IS NULL OR name != '')").get(id) as Row | undefined;
    return row ? strategyRow(row) : null;
  }
  /** Every strategy that has this wallet: as its own (primary) wallet, or as the wallet of one of its lanes. With `records`, removed ones too. */
  strategiesOnWallet(walletId: string, { records = false } = {}): StrategyRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM strategies WHERE (wallet_id = ? OR id IN (SELECT strategy_id FROM strategy_lanes WHERE wallet_id = ?))
           ${records ? "" : "AND removed_at IS NULL"} ORDER BY created_at`,
        )
        .all(walletId, walletId) as Row[]
    ).map(strategyRow);
  }
  enabledStrategiesForWallet(walletId: string): StrategyRow[] {
    return this.strategiesOnWallet(walletId).filter((s) => s.enabled);
  }
  /**
   * The chains a strategy runs on, each with its wallet there, the primary first. Empty for a strategy on one chain (it has no lane
   * rows and works as it always did).
   */
  lanesOf(s: { id: string; chain: ChainKey; walletId: string }): { chain: ChainKey; walletId: string }[] {
    const rows = this.db.prepare("SELECT chain, wallet_id FROM strategy_lanes WHERE strategy_id = ?").all(s.id) as { chain: ChainKey; wallet_id: string }[];
    if (rows.length === 0) return [];
    const lanes = rows.map((r) => ({ chain: r.chain, walletId: r.wallet_id }));
    return [...lanes.filter((l) => l.chain === s.chain), ...lanes.filter((l) => l.chain !== s.chain)];
  }
  /**
   * Gives a strategy a wallet on a chain; a lane that exists is left as it is (its wallet holds its money and history). A lane's wallet
   * is never one that another strategy has. `leaseFrom`: see openLease.
   */
  addLane(strategyId: string, chain: ChainKey, walletId: string, leaseFrom: bigint | null = null): void {
    const added = this.db.prepare("INSERT OR IGNORE INTO strategy_lanes (strategy_id, chain, wallet_id) VALUES (?, ?, ?)").run(strategyId, chain, walletId);
    if (added.changes === 0) return;
    openLease(this.db, walletId, strategyId, { height: leaseFrom, exclusive: true });
    dropOtherLaneSets(this, strategyId, null);
  }
  /**
   * `laneTransfers`: where the switch "Moves between chains" of a new strategy starts; an edit never changes it (setLaneTransfers does).
   * The strategy gets the lease of its wallet in the same transaction (`leaseFrom`: see openLease), and gives back one it moves off.
   */
  saveStrategy(id: string | null, chain: ChainKey, input: StrategyInput, laneTransfers = DEFAULT_LANE_TRANSFERS, leaseFrom: bigint | null = null): StrategyRow {
    const t = now();
    const { name, enabled, walletId, ...rest } = input;
    // Stored resolved, both forms: the speed decides, `rebalance` is what older clients read back.
    const catchUpBps = catchUpOf(rest);
    // The pricing policy and the older stock rules are stored to agree: the policy wins when both are given (see stockRulesWithPolicy).
    const stock = stockRulesWithPolicy(rest.stockRules, rest.pricingPolicy);
    const config = { ...rest, stockRules: stock.rules, pricingPolicy: stock.policy, catchUpBps, rebalance: rebalanceOf(catchUpBps) };
    if (id)
      return this.transaction(() => {
        const before = this.getStrategy(id);
        this.db
          .prepare("UPDATE strategies SET wallet_id = ?, chain = ?, name = ?, enabled = ?, config = ?, updated_at = ? WHERE id = ?")
          .run(walletId, chain, name, enabled ? 1 : 0, JSON.stringify(config), t, id);
        if (before && before.walletId !== walletId) {
          releaseLeases(this.db, id, before.walletId);
          openLease(this.db, walletId, id, { height: leaseFrom });
        }
        return this.getStrategy(id)!;
      });
    const newId = randomUUID();
    return this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at, lane_transfers) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(newId, walletId, chain, name, enabled ? 1 : 0, JSON.stringify(config), t, t, laneTransfers ? 1 : 0);
      openLease(this.db, walletId, newId, { height: leaseFrom });
      return this.getStrategy(newId)!;
    });
  }
  /** Marks a strategy closing (off, with the owner's pot plan) or archived (its wallets are given back). Never reopens one. */
  setStrategyLifecycle(id: string, lifecycle: "closing" | "archived", closePlan?: unknown): void {
    const t = now();
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE strategies SET lifecycle = ?, enabled = 0, close_plan = COALESCE(?, close_plan), closed_at = COALESCE(closed_at, ?), updated_at = ? WHERE id = ?",
        )
        .run(lifecycle, closePlan === undefined ? null : JSON.stringify(closePlan), t, t, id);
      if (lifecycle === "archived") releaseLeases(this.db, id);
    });
  }
  closePlanOf(id: string): unknown {
    const row = this.db.prepare("SELECT close_plan FROM strategies WHERE id = ?").get(id) as { close_plan: string | null } | undefined;
    return row?.close_plan ? JSON.parse(row.close_plan) : null;
  }
  setStrategyEnabled(id: string, enabled: boolean): void {
    this.db.prepare("UPDATE strategies SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, now(), id);
  }
  /** For one no money went through: everything of it goes. */
  deleteStrategy(id: string): void {
    this.db.prepare("DELETE FROM strategies WHERE id = ?").run(id);
    this.forgetWaits(id);
  }
  /** Takes an archived strategy out of every list; its row and history stay. */
  removeStrategy(id: string): void {
    this.db.prepare("UPDATE strategies SET removed_at = ? WHERE id = ? AND removed_at IS NULL").run(now(), id);
    this.forgetWaits(id);
  }
  /** Why its money waited is kept beside the settings, not in a table that cascades. */
  private forgetWaits(id: string): void {
    this.db.prepare("DELETE FROM settings WHERE key IN (?, ?) OR key LIKE ?").run(`lane-waits:${id}`, `pot-wait:${id}`, `pot-wait:${id}:%`);
  }
  /** Whether money has ever moved through this strategy: credits, batches or trades. Its address can't change after that. */
  strategyHasHistory(id: string): boolean {
    const any = (sql: string) => this.db.prepare(sql).get(id) !== undefined;
    return (
      any("SELECT 1 FROM credits WHERE strategy_id = ? LIMIT 1") ||
      any("SELECT 1 FROM batches WHERE strategy_id = ? LIMIT 1") ||
      any("SELECT 1 FROM executions WHERE strategy_id = ? LIMIT 1")
    );
  }

  // ---------------- baskets ----------------

  listBaskets(): Basket[] {
    return (this.db.prepare("SELECT * FROM baskets WHERE removed_at IS NULL ORDER BY created_at").all() as Row[]).map(basketRow);
  }
  getBasket(id: string): Basket | null {
    const row = this.db.prepare("SELECT * FROM baskets WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return row ? basketRow(row) : null;
  }
  /** The basket, removed or not, for the history that names it. */
  basketRecord(id: string): Basket | null {
    const row = this.db.prepare("SELECT * FROM baskets WHERE id = ?").get(id) as Row | undefined;
    return row ? basketRow(row) : null;
  }
  /** For the history alone: every basket there is or was. */
  basketRecords(): Basket[] {
    return (this.db.prepare("SELECT * FROM baskets ORDER BY created_at").all() as Row[]).map(basketRow);
  }
  saveBasket(id: string | null, input: BasketInput): Basket {
    const t = now();
    const { name, chain, ...config } = input;
    if (id) {
      return this.transaction(() => {
        const before = this.getBasket(id);
        this.db.prepare("UPDATE baskets SET name = ?, chain = ?, config = ?, updated_at = ? WHERE id = ?").run(name, chain, JSON.stringify(config), t, id);
        const after = this.getBasket(id)!;
        // A rename or a new description is not a change to what is bought: only tokens and weights make a revision.
        if (before && !basketDiffIsEmpty(diffBasket(after.chain, before.items, after.items))) {
          this.db
            .prepare("INSERT INTO basket_revisions (basket_id, chain, at, items_before, items_after) VALUES (?, ?, ?, ?, ?)")
            .run(id, after.chain, t, JSON.stringify(before.items), JSON.stringify(after.items));
        }
        return after;
      });
    }
    const newId = randomUUID();
    this.db
      .prepare("INSERT INTO baskets (id, chain, name, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(newId, chain, name, JSON.stringify(config), t, t);
    return this.getBasket(newId)!;
  }
  /** Takes a basket out of use; its row stays for the history that names it. */
  removeBasket(id: string): void {
    this.db.prepare("UPDATE baskets SET removed_at = ? WHERE id = ? AND removed_at IS NULL").run(now(), id);
  }
  deleteBasket(id: string): void {
    this.db.prepare("DELETE FROM baskets WHERE id = ?").run(id);
  }
  /** Saved edits of the given baskets on one chain, newest first. */
  basketChanges(basketIds: string[], chain: ChainKey, limit: number): BasketChange[] {
    if (basketIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT r.id, r.basket_id, r.at, r.items_before, r.items_after, b.name
         FROM basket_revisions r JOIN baskets b ON b.id = r.basket_id
         WHERE r.basket_id IN (${basketIds.map(() => "?").join(",")}) AND r.chain = ? ORDER BY r.id DESC LIMIT ?`,
      )
      .all(...basketIds, chain, limit) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      basketId: String(r.basket_id),
      basketName: String(r.name),
      at: String(r.at),
      before: json(r.items_before, []),
      after: json(r.items_after, []),
    }));
  }

  // ---------------- pots (credits) and batches ----------------

  /** Insert-if-absent: one credit per (deposit, strategy, lane) — the deposit double-processing guard. */
  addCredit(c: {
    strategyId: string;
    walletId: string;
    depositId: string | null;
    sourceExecutionId?: string | null;
    asset: string;
    amount: string;
    note?: string | null;
    /** Money of a simulated deposit: it stays in batches of its own and is never mixed with real money. */
    simulated?: boolean;
    /** Kept for this token: only a leg of it spends the money (strategy policy unavailableFunds "keep"). */
    reservedFor?: string | null;
    /** The batch that left this money in the pot for a token it couldn't buy. */
    sourceBatchId?: string | null;
    /** The closed strategy this money was transferred from. */
    sourceStrategyId?: string | null;
    /** The conversion (a pot buy of another stablecoin for a stock buy) this money is the output of; one credit per conversion. */
    convertedFrom?: string | null;
    /** The lane (chain) this money is owed to (it landed on another chain's wallet and no scheduler spends it there), or `cash`. */
    reservedForLane?: LaneReservation | null;
    /** The lane transfer (bridge operation) this money is the arrival or the refund of; one credit per transfer. */
    transferredFrom?: string | null;
    /** The credit's id, when the caller needs to refer to it (a one-time run spends exactly this credit). */
    id?: string;
  }): boolean {
    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO credits (id, strategy_id, wallet_id, deposit_id, source_execution_id, asset, amount, note, simulated, reserved_for, source_batch_id, source_strategy_id, converted_from, reserved_for_lane, transferred_from, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        c.id ?? randomUUID(),
        c.strategyId,
        c.walletId,
        c.depositId,
        c.sourceExecutionId ?? null,
        c.asset,
        c.amount,
        c.note ?? null,
        c.simulated ? 1 : 0,
        c.reservedFor ?? null,
        c.sourceBatchId ?? null,
        c.sourceStrategyId ?? null,
        c.convertedFrom ?? null,
        c.reservedForLane ?? null,
        c.transferredFrom ?? null,
        now(),
      );
    return res.changes > 0;
  }
  openCredits(strategyId: string): CreditRow[] {
    return this.creditRows(this.db.prepare("SELECT * FROM credits WHERE strategy_id = ? AND batch_id IS NULL ORDER BY created_at").all(strategyId) as Row[]);
  }
  /**
   * What one lane may spend: its wallet's open credits that are not owed to another lane. Money that landed here for another
   * lane stays out of every plan, preview and fee check of this one until it is moved (or never, in this phase).
   */
  spendableCredits(strategyId: string, walletId: string): CreditRow[] {
    return this.creditRows(
      this.db
        .prepare(
          `SELECT * FROM credits WHERE strategy_id = ? AND wallet_id = ? AND batch_id IS NULL AND (reserved_for_lane IS NULL OR reserved_for_lane LIKE '${RELEASED_LANE}%') ORDER BY created_at`,
        )
        .all(strategyId, walletId) as Row[],
    );
  }
  /** The stablecoin share of deposits that landed on this wallet, still to be booked as cash kept (never part of a lane's pot). */
  keptCashCredits(strategyId: string, walletId: string): CreditRow[] {
    return this.creditRows(
      this.db
        .prepare(`SELECT * FROM credits WHERE strategy_id = ? AND wallet_id = ? AND batch_id IS NULL AND reserved_for_lane = '${CASH}' ORDER BY created_at`)
        .all(strategyId, walletId) as Row[],
    );
  }
  /** Whether any part of this deposit was credited to the strategy already, whichever lane it went to. */
  hasDepositCredit(depositId: string, strategyId: string): boolean {
    return this.db.prepare("SELECT 1 FROM credits WHERE deposit_id = ? AND strategy_id = ? LIMIT 1").get(depositId, strategyId) !== undefined;
  }
  /**
   * Credits moving to one of a strategy's lanes: taken by a lane transfer (`lane:<id>`) that has sent its money and not settled yet.
   * One planned but not sent, or stopped for the owner, is not moving.
   */
  inTransitCredits(
    strategyId: string,
    states: readonly BridgeState[] = ["SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "DESTINATION_EXECUTION"],
  ): { walletId: string; asset: string; amount: string; toChain: ChainKey }[] {
    return (
      this.db
        .prepare(
          // From the strategy's transfers (bridge_ops_strategy) to their credits (credits_batch), not a scan of every credit.
          `SELECT c.wallet_id, c.asset, c.amount, c.reserved_for_lane FROM bridge_ops b JOIN credits c ON c.batch_id = 'lane:' || b.id
           WHERE b.strategy_id = ? AND b.mode = 'live' AND b.state IN (${states.map(() => "?").join(", ")})`,
        )
        .all(strategyId, ...states) as Row[]
    ).map((r) => ({ walletId: String(r.wallet_id), asset: String(r.asset), amount: String(r.amount), toChain: r.reserved_for_lane as ChainKey }));
  }
  /** Every credit a deposit made, open or taken, with its lane reservation and what took it as stored (deposit-split.ts reads them). */
  depositCredits(depositId: string): { id: string; strategyId: string; amount: string; reservedForLane: string | null; batchId: string | null }[] {
    return (
      this.db
        .prepare("SELECT id, strategy_id, amount, reserved_for_lane, batch_id FROM credits WHERE deposit_id = ? ORDER BY created_at")
        .all(depositId) as Row[]
    ).map((r) => ({
      id: String(r.id),
      strategyId: String(r.strategy_id),
      amount: String(r.amount),
      reservedForLane: str(r.reserved_for_lane),
      batchId: str(r.batch_id),
    }));
  }
  private creditRows(rows: Row[]): CreditRow[] {
    return rows.map((r) => ({
      id: String(r.id),
      strategyId: String(r.strategy_id),
      walletId: String(r.wallet_id),
      depositId: str(r.deposit_id),
      asset: String(r.asset),
      amount: String(r.amount),
      simulated: Boolean(r.simulated),
      reservedFor: str(r.reserved_for),
      sourceExecutionId: str(r.source_execution_id),
      sourceBatchId: str(r.source_batch_id),
      convertedFrom: str(r.converted_from),
      reservedForLane: owedLane(r.reserved_for_lane),
      createdAt: String(r.created_at),
    }));
  }
  /**
   * Makes reserved credits free again (any leg may spend them), only those still open and still reserved for the token read:
   * nothing spent or moved meanwhile is touched. Returns how many changed.
   */
  releaseReservations(credits: { id: string; reservedFor: string }[]): number {
    const stmt = this.db.prepare("UPDATE credits SET reserved_for = NULL WHERE id = ? AND batch_id IS NULL AND reserved_for = ?");
    let n = 0;
    for (const c of credits) n += Number(stmt.run(c.id, c.reservedFor).changes);
    return n;
  }
  /**
   * Frees the open credits of a strategy that are owed to a lane outside `keep` (a chain it no longer buys on): the lane they sit on
   * spends them (the column keeps a RELEASED_LANE marker). Credits already in a transfer (or spent) are not touched. Returns how many changed.
   * A deposit may have had its part for that lane freed before (the lane left and came back, or debts were netted, ADR 0028): the
   * marker then carries the credit's own id, so the guard against crediting a part twice never stops a release.
   */
  releaseLaneReservations(strategyId: string, keep: ChainKey[]): number {
    const marks = keep.map(() => "?").join(", ");
    const res = this.db
      .prepare(
        `UPDATE credits SET reserved_for_lane = '${RELEASED_LANE}' || reserved_for_lane || CASE WHEN EXISTS (
           SELECT 1 FROM credits o WHERE o.deposit_id = credits.deposit_id AND o.strategy_id = credits.strategy_id
             AND o.reserved_for_lane = '${RELEASED_LANE}' || credits.reserved_for_lane) THEN ':' || credits.id ELSE '' END
         WHERE strategy_id = ? AND batch_id IS NULL AND reserved_for_lane IS NOT NULL AND reserved_for_lane NOT LIKE '${RELEASED_LANE}%'
           AND reserved_for_lane != '${CASH}' AND reserved_for_lane NOT IN (${marks})`,
      )
      .run(strategyId, ...keep);
    return Number(res.changes);
  }
  /** Marks credits as spent (or ignored). Only credits still open are taken: a batch can't double-spend. */
  consumeCredits(ids: string[], batchId: string): number {
    let n = 0;
    const stmt = this.db.prepare("UPDATE credits SET batch_id = ? WHERE id = ? AND batch_id IS NULL");
    for (const id of ids) n += Number(stmt.run(batchId, id).changes);
    return n;
  }
  /**
   * Sets aside for good every part of a deposit still open in a strategy's books (a deposit below minDepositUsd): the lane's own,
   * what is owed to other lanes, the stablecoin share. Parts already in a batch or a transfer are not touched. Returns how many.
   */
  ignoreDepositCredits(depositId: string, strategyId: string): number {
    const parts = this.db.prepare("SELECT id FROM credits WHERE deposit_id = ? AND strategy_id = ? AND batch_id IS NULL").all(depositId, strategyId) as {
      id: string;
    }[];
    let n = 0;
    for (const { id } of parts) n += this.consumeCredits([id], `ignored:${id}`);
    return n;
  }
  insertBatch(b: { id: string; strategyId: string; basketId: string | null; totalUsd: number | null; plan: unknown }): void {
    this.db
      .prepare("INSERT INTO batches (id, strategy_id, basket_id, total_usd, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(b.id, b.strategyId, b.basketId, b.totalUsd, JSON.stringify(b.plan), now());
  }
  /** USD a strategy keeps in stablecoins ("Keep in stablecoins" basket share): kept as-is + converted. */
  cashHeldUsd(strategyId: string): number {
    const kept = this.db.prepare("SELECT COALESCE(SUM(json_extract(plan, '$.cashKeptUsd')), 0) v FROM batches WHERE strategy_id = ?").get(strategyId) as Row;
    const converted = this.db
      .prepare(
        "SELECT COALESCE(SUM(usd_value), 0) v FROM executions WHERE strategy_id = ? AND kind = 'auto_buy' AND status = 'confirmed' AND json_extract(params, '$.cash') = 1",
      )
      .get(strategyId) as Row;
    return Number(kept.v) + Number(converted.v);
  }
  /**
   * USD of stablecoin input a strategy's batches left untouched since a moment ("keep in stablecoins" on a stablecoin deposit).
   * A batch records no mode of its own, so live-only counts the batches that have a live trade, and those with no trade at all: a
   * batch that only kept cash (the stablecoin share of a deposit on a lane, planner.ts) is real money sitting in the wallet; test
   * money values its cash at 0.
   */
  cashKeptUsdSince(strategyId: string, since: string, liveOnly: boolean): number {
    const live = liveOnly
      ? `AND (EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = batches.id AND x.mode = 'live')
              OR NOT EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = batches.id))`
      : "";
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(json_extract(plan, '$.cashKeptUsd')), 0) v FROM batches WHERE strategy_id = ? AND created_at >= ? ${live}`)
      .get(strategyId, since) as Row;
    return Number(row.v);
  }
  /** Average USD of a strategy's latest basket batches (simulated ones included); null without any priced batch. */
  averageBatchUsd(strategyId: string, last: number): number | null {
    const row = this.db
      .prepare(
        `SELECT AVG(total_usd) v FROM (SELECT total_usd FROM batches WHERE strategy_id = ? AND basket_id IS NOT NULL ORDER BY created_at DESC LIMIT ?)
         WHERE total_usd IS NOT NULL`,
      )
      .get(strategyId, last) as Row;
    return row.v === null ? null : Number(row.v);
  }
  /** The last batch of one lane: a lane other than the strategy's own (`lane` its chain), or the strategy's own (null). */
  lastLaneBatchAt(strategyId: string, lane: ChainKey | null): string | null {
    const row = this.db
      .prepare(
        `SELECT created_at FROM batches WHERE strategy_id = ? AND basket_id IS NOT NULL AND ${lane ? "json_extract(plan, '$.lane') = ?" : "json_extract(plan, '$.lane') IS NULL"}
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(...(lane ? [strategyId, lane] : [strategyId])) as Row | undefined;
    return row ? String(row.created_at) : null;
  }
  lastBatchAt(strategyId: string): string | null {
    const row = this.db
      .prepare("SELECT created_at FROM batches WHERE strategy_id = ? AND basket_id IS NOT NULL ORDER BY created_at DESC LIMIT 1")
      .get(strategyId) as Row | undefined;
    return row ? String(row.created_at) : null;
  }
  /**
   * Sum of tokens a strategy has bought (confirmed buys), per token: the basis for the catch-up split. Conversions of the
   * "keep in stablecoins" share are left out: they count as cash (cashHeldUsd), or the same dollars would count twice once
   * that stablecoin is held outside the basket. By rowid, so the holdings still come from the covering index.
   */
  acquiredByToken(strategyId: string, chain?: ChainKey): Map<string, { acquired: bigint; investedUsd: number }> {
    // A strategy with lanes asks per chain (a token's address means a token only on its chain); one without asks for all, as ever.
    const onChain = chain ? " AND chain = ?" : "";
    const rows = this.db
      .prepare(
        `SELECT asset_out, actual_out, usd_value FROM executions
         WHERE strategy_id = ? AND kind = 'auto_buy' AND status = 'confirmed' AND asset_out IS NOT NULL AND ${NOT_CONVERSION}${onChain}
           AND rowid NOT IN (SELECT rowid FROM executions WHERE strategy_id = ? AND kind = 'auto_buy' AND status = 'confirmed' AND json_extract(params, '$.cash') = 1)`,
      )
      .all(...(chain ? [strategyId, chain, strategyId] : [strategyId, strategyId])) as {
      asset_out: string;
      actual_out: string | null;
      usd_value: number | null;
    }[];
    const out = new Map<string, { acquired: bigint; investedUsd: number }>();
    for (const r of rows) {
      const cur = out.get(r.asset_out) ?? { acquired: 0n, investedUsd: 0 };
      out.set(r.asset_out, { acquired: cur.acquired + BigInt(r.actual_out ?? "0"), investedUsd: cur.investedUsd + (r.usd_value ?? 0) });
    }
    return out;
  }

  // ---------------- deposits ----------------

  /** Returns the stored deposit, or null if it was already known (dedupe on chain+wallet+tx+logIndex), also when its history was erased since. */
  insertDeposit(d: Omit<DepositRow, "id" | "detectedAt">): DepositRow | null {
    const id = randomUUID();
    // A transaction is in one block: seen again in another, the chain replaced the first, and its logs may be numbered anew.
    const moved = this.db
      .prepare("SELECT 1 FROM deposits WHERE chain = ? AND wallet_id = ? AND tx_hash = ? AND block_number <> ? LIMIT 1")
      .get(d.chain, d.walletId, d.txHash, d.blockNumber);
    if (moved || this.db.prepare("SELECT 1 FROM erased_deposits WHERE wallet_id = ? AND tx_hash = ?").get(d.walletId, d.txHash)) return null;
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO deposits (id, chain, wallet_id, tx_hash, log_index, asset, amount, from_address, block_number, block_time, status, note, usd_value, simulated, detected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        d.chain,
        d.walletId,
        d.txHash,
        d.logIndex,
        d.asset,
        d.amount,
        d.fromAddress,
        d.blockNumber,
        d.blockTime,
        d.status,
        d.note,
        d.usdValue,
        d.simulated ? 1 : 0,
        now(),
      );
    return res.changes === 0 ? null : this.getDeposit(id);
  }
  getDeposit(id: string): DepositRow | null {
    const row = this.db.prepare("SELECT * FROM deposits WHERE id = ?").get(id) as Row | undefined;
    return row ? depositRow(row) : null;
  }
  setDepositUsd(id: string, usd: number | null): void {
    this.db.prepare("UPDATE deposits SET usd_value = ? WHERE id = ?").run(usd, id);
  }
  listDeposits(q: { chain?: ChainKey; walletId?: string; limit: number; offset: number }): { items: DepositRow[]; total: number } {
    const where: string[] = [];
    const args: string[] = [];
    if (q.chain) where.push("chain = ?"), args.push(q.chain);
    if (q.walletId) where.push("wallet_id = ?"), args.push(q.walletId);
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number((this.db.prepare(`SELECT COUNT(*) c FROM deposits ${w}`).get(...args) as Row).c);
    const rows = this.db.prepare(`SELECT * FROM deposits ${w} ORDER BY detected_at DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as Row[];
    return { items: rows.map(depositRow), total };
  }

  // ---------------- executions ----------------

  /**
   * Nothing is queued on a wallet without a key any more. Whoever queues has read the wallet and then waited for the chain, and it can be
   * removed meanwhile, so it is looked at again in the write itself (here and in insertBridgeOp).
   */
  assertNotRemoved(...walletIds: string[]): void {
    for (const id of walletIds)
      if (this.db.prepare("SELECT 1 FROM wallets WHERE id = ? AND removed_at IS NOT NULL").get(id))
        throw new HttpError(409, "wallet_removed", "This wallet was removed; nothing was changed");
  }
  /**
   * Where a payment asked for earlier goes, which the address book may still allow: the wallet of ours there, when it was removed since then
   * (ISO) and its key with it. One removed before that is paid on purpose, as an address of the book; a watched one had no key here to lose.
   */
  removedDestination(chain: ChainKey, address: string | null, askedAt: string): string | null {
    if (address === null) return null;
    const gone = this.db
      .prepare("SELECT id, address FROM wallets WHERE chain = ? AND removed_at >= ? AND key_source NOT IN ('watch', 'contract')")
      .all(chain, askedAt) as { id: string; address: string }[];
    return gone.find((w) => normalizeAsset(chain, w.address) === normalizeAsset(chain, address))?.id ?? null;
  }
  /** Called right before the write, with no wait in between. What one request waits for is checked by the wallet itself (api/funding.ts). */
  assertDestinationKept(chain: ChainKey, address: string | null, askedAt: string): void {
    const gone = this.removedDestination(chain, address, askedAt);
    if (gone) this.assertNotRemoved(gone);
  }
  /** Insert-if-absent; the unique indexes make planning idempotent across restarts and rescans. */
  insertExecution(e: NewExecution): ExecutionRow | null {
    this.assertNotRemoved(e.walletId);
    const id = randomUUID();
    const t = now();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO executions (id, kind, mode, status, chain, wallet_id, deposit_id, strategy_id, batch_id, parent_id, asset_in, asset_out, amount_in, to_address, params, not_before, next_attempt_at, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        e.kind,
        e.mode,
        e.status,
        e.chain,
        e.walletId,
        e.depositId,
        e.strategyId,
        e.batchId ?? null,
        e.parentId,
        e.assetIn,
        e.assetOut,
        e.amountIn,
        e.toAddress,
        JSON.stringify(e.params ?? {}),
        e.notBefore ?? null,
        e.nextAttemptAt ?? 0,
        e.error ?? null,
        t,
        t,
      );
    return res.changes === 0 ? null : this.getExecution(id);
  }
  getExecution(id: string): ExecutionRow | null {
    const row = this.db.prepare("SELECT * FROM executions WHERE id = ?").get(id) as Row | undefined;
    return row ? executionRow(row) : null;
  }
  /**
   * The buys a strategy's pot paid for, oldest first, each with what it gave back to the pot ("0" when nothing). Without their stored
   * quote, most of a row, and one at a time: the books read years of them every few minutes (engine/reconcile.ts).
   */
  *potBuys(strategyId: string): Generator<{ buy: Omit<ExecutionRow, "quote">; returned: string }> {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS_BUT_QUOTE}, (SELECT amount FROM credits WHERE source_execution_id = executions.id) AS returned
         FROM executions WHERE strategy_id = ? AND kind IN ('auto_buy', 'gas_topup') AND parent_id IS NULL ORDER BY created_at`,
      )
      .iterate(strategyId) as Iterable<Row>;
    for (const row of rows) {
      const { quote: _q, ...buy } = executionRow(row);
      yield { buy, returned: str(row.returned) ?? "0" };
    }
  }
  /** The buy a transfer delivers, also when it sends what an earlier transfer of the same buy kept back; null for anything else. */
  buyBehind(e: Pick<ExecutionRow, "parentId">): ExecutionRow | null {
    let p = e.parentId ? this.getExecution(e.parentId) : null;
    while (p?.kind === "forward") p = p.parentId ? this.getExecution(p.parentId) : null;
    return p;
  }
  updateExecution(id: string, patch: Partial<ExecutionPatch>): ExecutionRow {
    this.patchExecution(id, patch);
    return this.getExecution(id)!;
  }
  /**
   * Applies the patch only while the execution is still in one of `from`; null when something else moved it first
   * (an operator's cancel while the engine was waiting on an RPC). The check and the write are one statement.
   */
  transitionExecution(id: string, from: readonly ExecutionStatus[], patch: Partial<ExecutionPatch>): ExecutionRow | null {
    return this.patchExecution(id, patch, from) ? this.getExecution(id)! : null;
  }
  private patchExecution(id: string, patch: Partial<ExecutionPatch>, from?: readonly ExecutionStatus[]): boolean {
    const cols: string[] = [];
    const args: (string | number | null)[] = [];
    const map: Record<keyof ExecutionPatch, string> = {
      status: "status",
      mode: "mode",
      amountIn: "amount_in",
      expectedOut: "expected_out",
      minOut: "min_out",
      actualOut: "actual_out",
      dex: "dex",
      route: "route",
      priceImpactBps: "price_impact_bps",
      usdValue: "usd_value",
      quote: "quote",
      txs: "txs",
      txHash: "tx_hash",
      feeNative: "fee_native",
      feeUsd: "fee_usd",
      error: "error",
      attempts: "attempts",
      nextAttemptAt: "next_attempt_at",
      notBefore: "not_before",
      delivery: "delivery",
      assetOut: "asset_out",
    };
    for (const [k, v] of Object.entries(patch) as [keyof ExecutionPatch, unknown][]) {
      cols.push(`${map[k]} = ?`);
      args.push(k === "quote" || k === "txs" ? JSON.stringify(v) : (v as string | number | null));
    }
    const t = now();
    cols.push("updated_at = ?");
    args.push(t);
    if (patch.status === "confirmed") {
      cols.push("confirmed_at = COALESCE(confirmed_at, ?)");
      args.push(t);
    }
    const guard = from ? ` AND status IN (${from.map(() => "?").join(",")})` : "";
    return Number(this.db.prepare(`UPDATE executions SET ${cols.join(", ")} WHERE id = ?${guard}`).run(...args, id, ...(from ?? [])).changes) > 0;
  }
  /** Executions due for processing, oldest first. */
  dueExecutions(statuses: ExecutionStatus[], limit = -1): ExecutionRow[] {
    return (
      this.db
        .prepare(`SELECT * FROM executions WHERE status IN (${statuses.map(() => "?").join(",")}) AND next_attempt_at <= ? ORDER BY created_at, rowid LIMIT ?`)
        .all(...statuses, Date.now(), limit) as Row[]
    ).map(executionRow);
  }
  /**
   * The wallet's buys that may still spend `asset` (planned, being prepared, or with a transaction in flight), `exceptId` left out:
   * what a router's allowance has to keep covering for them (Executor.allowanceTarget). `+kind` keeps SQLite on the status index: by kind
   * it would read every buy ever made, at every step of every buy.
   */
  openBuysFrom(walletId: string, asset: string, exceptId: string): ExecutionRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM executions WHERE wallet_id = ? AND lower(asset_in) = lower(?) AND id != ?
             AND +kind IN ('auto_buy', 'manual_buy', 'gas_topup') AND status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted')
           ORDER BY created_at`,
        )
        .all(walletId, asset, exceptId) as Row[]
    ).map(executionRow);
  }
  /**
   * The route the last quote of each token showed (SwapRoute), among the latest buys the strategy planned on this wallet, refused ones too.
   * Its gas and how it was delivered are left out once older than GAS_SEEN_FOR_MS: a pot it holds back asks for no quote that would correct it.
   */
  lastSwapRoutes(strategyId: string, walletId: string): Map<string, SwapRoute> {
    const rows = this.db
      .prepare(
        `SELECT asset_out AS token, json_extract(params, '$.swapRoute.router') AS router, json_extract(params, '$.swapRoute.gas') AS gas,
                json_extract(params, '$.swapRoute.delivery') AS delivery, updated_at
         FROM (SELECT rowid AS n, asset_out, params, wallet_id, created_at, updated_at FROM executions WHERE strategy_id = ? AND kind = 'auto_buy' ORDER BY created_at DESC, n DESC LIMIT 200)
         WHERE wallet_id = ? AND router IS NOT NULL ORDER BY created_at DESC, n DESC`,
      )
      .all(strategyId, walletId) as { token: string; router: string; gas: number | null; delivery: SwapRoute["delivery"] | null; updated_at: string }[];
    const since = new Date(Date.now() - GAS_SEEN_FOR_MS).toISOString();
    const out = new Map<string, SwapRoute>();
    for (const { token, router, gas, delivery, updated_at } of rows) {
      if (out.has(token)) continue;
      const fresh = updated_at >= since;
      out.set(token, { router, ...(gas !== null && fresh ? { gas } : {}), ...(delivery && fresh ? { delivery } : {}) });
    }
    return out;
  }
  /**
   * The fee each swap of the strategy's latest buys on this wallet was built to pay (params.builtFee), newest first: what a plan counts
   * in place of the estimate (engine/seen-fees.ts). Only where the chain's transaction names its whole fee.
   */
  seenSwapFees(strategyId: string, walletId: string): SeenFee[] {
    const rows = this.db
      .prepare(
        `SELECT status, json_extract(params, '$.builtFee.fee') AS fee, json_extract(params, '$.builtFee.level') AS level,
                json_extract(params, '$.builtFee.at') AS at, json_extract(params, '$.builtFee.refused') AS refused
         FROM (SELECT rowid AS n, status, params, wallet_id, created_at FROM executions WHERE strategy_id = ? AND kind = 'auto_buy' ORDER BY created_at DESC, n DESC LIMIT 200)
         WHERE wallet_id = ? AND fee IS NOT NULL ORDER BY created_at DESC, n DESC`,
      )
      .all(strategyId, walletId) as { status: string; fee: string; level: string; at: number; refused: number | null }[];
    return rows.map((r) => ({ fee: BigInt(r.fee), level: r.level as FeeLevel, at: r.at, paid: r.status === "confirmed", refused: r.refused === 1 }));
  }
  /** The open buys its batch planned before this one, paid with the same asset from the same wallet, in that order. */
  openBuysAhead(e: ExecutionRow): ExecutionRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM executions WHERE batch_id = ? AND wallet_id = ? AND lower(asset_in) = lower(?) AND kind = 'auto_buy'
             AND status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted')
             AND (created_at, rowid) < (SELECT created_at, rowid FROM executions WHERE id = ?)
           ORDER BY created_at, rowid`,
        )
        .all(e.batchId, e.walletId, e.assetIn, e.id) as Row[]
    ).map(executionRow);
  }
  /** What an earlier request with this idempotency key queued for the wallet (kind `close_accounts`), oldest first. */
  executionsByIdempotencyKey(walletId: string, kind: Execution["kind"], key: string): ExecutionRow[] {
    return (
      this.db
        .prepare("SELECT * FROM executions WHERE wallet_id = ? AND kind = ? AND json_extract(params, '$.idempotencyKey') = ? ORDER BY created_at, rowid")
        .all(walletId, kind, key) as Row[]
    ).map(executionRow);
  }
  executionsByStatus(statuses: ExecutionStatus[]): ExecutionRow[] {
    return (
      this.db.prepare(`SELECT * FROM executions WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY created_at`).all(...statuses) as Row[]
    ).map(executionRow);
  }
  /**
   * The buy or transfer of ours that sent a transaction with this hash. The latest hash of an execution is indexed; the others
   * (an approval, an earlier attempt that was replaced) are only in its txs, which are searched among recent executions
   * (an on-chain arrival is seen shortly after the transaction was sent).
   */
  executionByTxHash(chain: ChainKey, hash: string, recentDays = 14): ExecutionRow | null {
    const direct = this.db.prepare("SELECT * FROM executions WHERE tx_hash = ? AND chain = ? LIMIT 1").get(hash, chain) as Row | undefined;
    if (direct) return executionRow(direct);
    const since = new Date(Date.now() - recentDays * 86_400_000).toISOString();
    const row = this.db
      .prepare("SELECT * FROM executions WHERE created_at >= ? AND chain = ? AND txs != '[]' AND instr(txs, ?) > 0 LIMIT 1")
      .get(since, chain, hash) as Row | undefined;
    return row ? executionRow(row) : null;
  }
  listExecutions(q: { status?: string; kind?: string; chain?: string; strategyId?: string; walletId?: string; limit: number; offset: number }): {
    items: ExecutionRow[];
    total: number;
  } {
    const where: string[] = [];
    const args: string[] = [];
    for (const [col, val] of [
      ["status", q.status],
      ["kind", q.kind],
      ["chain", q.chain],
      ["strategy_id", q.strategyId],
      ["wallet_id", q.walletId],
    ] as const) {
      if (val) where.push(`${col} = ?`), args.push(val);
    }
    if (q.walletId && where.length === 1) where.push(OF_WALLET);
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number((this.db.prepare(`SELECT COUNT(*) c FROM executions ${w}`).get(...args) as Row).c);
    const rows = this.db
      .prepare(`SELECT * FROM executions ${w} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset) as Row[];
    return { items: rows.map(executionRow), total };
  }
  /** Executions that are not finished (pending … submitted), optionally on one chain. */
  activeExecutionCount(chain?: ChainKey): number {
    const statuses = "('pending','quoted','simulated','signed','submitted')";
    const row = (
      chain
        ? this.db.prepare(`SELECT COUNT(*) c FROM executions WHERE status IN ${statuses} AND chain = ?`).get(chain)
        : this.db.prepare(`SELECT COUNT(*) c FROM executions WHERE status IN ${statuses}`).get()
    ) as Row;
    return Number(row.c);
  }
  /**
   * USD spent today (UTC) by non-failed buys and gas top-ups, optionally for one strategy. A buy counts on the day it may first run:
   * its not_before when it has one (planned now to run later, e.g. a stock leg waiting for the US market to open),
   * otherwise its created_at. Counting a delayed buy on the day it was planned would leave the day it actually spends
   * without it, and the caps of that day would not hold. Ranges, not substr(): timestamps are ISO strings, so each half
   * reads its own index (created_at/strategy, not_before) instead of every trade ever made. The second half names its index:
   * without statistics the planner prefers an equality on strategy_id or kind, which reads the whole history of either.
   * `excludeIds` leaves executions out: the ones whose spend the engine holds in memory (reserved) instead, and the one being
   * sized, which must not count against itself.
   */
  spentTodayUsd(strategyId?: string, excludeIds: readonly string[] = []): number {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const from = start.toISOString();
    const to = new Date(start.getTime() + 86_400_000).toISOString();
    // A conversion's money is counted when its stock is bought from what it converted, not twice.
    const rest = `kind IN ('auto_buy','manual_buy','gas_topup') AND status NOT IN ('failed','skipped','cancelled','held') AND ${NOT_CONVERSION}
      ${strategyId ? "AND strategy_id = ?" : ""} ${excludeIds.length ? `AND id NOT IN (${excludeIds.map(() => "?").join(",")})` : ""}`;
    const sql = `SELECT
      (SELECT COALESCE(SUM(usd_value), 0) FROM executions WHERE created_at >= ? AND created_at < ? AND not_before IS NULL AND ${rest}) +
      (SELECT COALESCE(SUM(usd_value), 0) FROM executions INDEXED BY executions_not_before WHERE not_before >= ? AND not_before < ? AND ${rest}) s`;
    const filter = [...(strategyId ? [strategyId] : []), ...excludeIds];
    return Number((this.db.prepare(sql).get(from, to, ...filter, from, to, ...filter) as Row).s);
  }
  /**
   * A buy sized on a later UTC day than the one it counts on (planned before midnight, or a stock leg held past its open by the
   * emergency stop) moves to today: its not_before becomes now, so spentTodayUsd counts it on the day it actually spends.
   */
  countOnToday(executionId: string): void {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    this.db
      .prepare("UPDATE executions SET not_before = ? WHERE id = ? AND COALESCE(not_before, created_at) < ?")
      .run(new Date().toISOString(), executionId, start.toISOString());
  }

  /** Whether the money of this execution was given back to its strategy's pot (deferred); spending it again would pay twice. */
  hasReturnedCredit(executionId: string): boolean {
    return this.db.prepare("SELECT 1 FROM credits WHERE source_execution_id = ?").get(executionId) !== undefined;
  }
  /** The credit that gave this execution's money back to the pot, or null. */
  returnedCredit(executionId: string): { asset: string; amount: string; createdAt: string } | null {
    const r = this.db.prepare("SELECT asset, amount, created_at FROM credits WHERE source_execution_id = ?").get(executionId) as Row | undefined;
    return r ? { asset: String(r.asset), amount: String(r.amount), createdAt: String(r.created_at) } : null;
  }

  // ---------------- one-time runs ----------------

  insertRun(r: { id: string; strategyId: string; plan: unknown; planHash: string; expiresAt: number; createdBy: string }): void {
    const t = now();
    this.db
      .prepare(
        "INSERT INTO runs (id, strategy_id, status, plan, plan_hash, expires_at, created_by, created_at, updated_at) VALUES (?, ?, 'planned', ?, ?, ?, ?, ?, ?)",
      )
      .run(r.id, r.strategyId, JSON.stringify(r.plan), r.planHash, r.expiresAt, r.createdBy, t, t);
  }
  getRun(id: string): RunRow | null {
    const r = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Row | undefined;
    return r ? runRow(r) : null;
  }
  listRuns(strategyId: string | null, limit: number): RunRow[] {
    const rows = strategyId
      ? this.db.prepare("SELECT * FROM runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT ?").all(strategyId, limit)
      : this.db.prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?").all(limit);
    return (rows as Row[]).map(runRow);
  }
  /** Moves a run on only from the given statuses: two requests for one run can't both confirm or execute it. */
  transitionRun(id: string, from: readonly string[], patch: { status: string; confirmedBy?: string; batchId?: string; error?: string | null }): boolean {
    const res = this.db
      .prepare(
        `UPDATE runs SET status = ?, confirmed_by = COALESCE(?, confirmed_by), batch_id = COALESCE(?, batch_id), error = ?, updated_at = ?
         WHERE id = ? AND status IN (${from.map(() => "?").join(",")})`,
      )
      .run(patch.status, patch.confirmedBy ?? null, patch.batchId ?? null, patch.error ?? null, now(), id, ...from);
    return Number(res.changes) > 0;
  }

  // ---------------- asset availability ----------------

  getAssetStatus(chain: ChainKey, asset: string): AssetStatusRow | null {
    const r = this.db.prepare("SELECT * FROM asset_status WHERE chain = ? AND asset = ?").get(chain, asset) as Row | undefined;
    return r ? assetStatusRow(r) : null;
  }
  listAssetStatus(chain?: ChainKey): AssetStatusRow[] {
    const rows = chain
      ? this.db.prepare("SELECT * FROM asset_status WHERE chain = ? ORDER BY updated_at DESC").all(chain)
      : this.db.prepare("SELECT * FROM asset_status ORDER BY updated_at DESC").all();
    return (rows as Row[]).map(assetStatusRow);
  }
  putAssetStatus(s: AssetStatusRow): void {
    this.db
      .prepare(
        `INSERT INTO asset_status (chain, asset, state, reason_code, reason, error_class, failures, next_check_at, last_failure_at, last_success_at, updated_at, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (chain, asset) DO UPDATE SET state = excluded.state, reason_code = excluded.reason_code, reason = excluded.reason,
           error_class = excluded.error_class, failures = excluded.failures, next_check_at = excluded.next_check_at,
           last_failure_at = excluded.last_failure_at, last_success_at = excluded.last_success_at, updated_at = excluded.updated_at,
           detail = excluded.detail`,
      )
      .run(
        s.chain,
        s.asset,
        s.state,
        s.reasonCode,
        s.reason,
        s.errorClass,
        s.failures,
        s.nextCheckAt,
        s.lastFailureAt,
        s.lastSuccessAt,
        s.updatedAt,
        s.detail && Object.keys(s.detail).length ? JSON.stringify(s.detail) : null,
      );
  }
  /** Buys of a strategy created and confirmed since `since` (ISO): what the retry-storm check compares. A lane counts its own chain's. */
  buyOutcomesSince(strategyId: string, since: string, chain?: ChainKey): { created: number; confirmed: number } {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) created, COALESCE(SUM(status = 'confirmed'), 0) confirmed FROM executions
         WHERE strategy_id = ? AND created_at >= ? AND kind IN ('auto_buy', 'gas_topup')${chain ? " AND chain = ?" : ""}`,
      )
      .get(...(chain ? [strategyId, since, chain] : [strategyId, since])) as Row;
    return { created: Number(r.created), confirmed: Number(r.confirmed) };
  }

  // ---------------- activity: batches and their paths ----------------

  /** The plans of a strategy's batches, one at a time: years of them are read together only by the books (engine/reconcile.ts). */
  *plansOfStrategy(strategyId: string): Generator<BatchRow["plan"]> {
    const rows = this.db.prepare("SELECT plan FROM batches WHERE strategy_id = ?").iterate(strategyId) as Iterable<Row>;
    for (const row of rows) yield json(row.plan, {});
  }
  getBatch(id: string): BatchRow | null {
    const row = this.db.prepare("SELECT * FROM batches WHERE id = ?").get(id) as Row | undefined;
    return row
      ? {
          id: String(row.id),
          strategyId: String(row.strategy_id),
          basketId: str(row.basket_id),
          totalUsd: num(row.total_usd),
          plan: json(row.plan, {}),
          createdAt: String(row.created_at),
        }
      : null;
  }
  /** Every credit a batch spent: deposits, wallet top-ups and returned money. */
  batchCredits(batchId: string): BatchCreditRow[] {
    return (this.db.prepare("SELECT * FROM credits WHERE batch_id = ? ORDER BY created_at, rowid").all(batchId) as Row[]).map((r) => ({
      id: String(r.id),
      strategyId: String(r.strategy_id),
      walletId: String(r.wallet_id),
      depositId: str(r.deposit_id),
      sourceExecutionId: str(r.source_execution_id),
      convertedFrom: str(r.converted_from),
      transferredFrom: str(r.transferred_from),
      asset: String(r.asset),
      amount: String(r.amount),
      note: str(r.note),
      simulated: Boolean(r.simulated),
      reservedFor: str(r.reserved_for),
      createdAt: String(r.created_at),
    }));
  }
  /** The buys (and gas top-up) a batch created, in the order they were planned. */
  batchExecutions(batchId: string): ExecutionRow[] {
    return (this.db.prepare("SELECT * FROM executions WHERE batch_id = ? ORDER BY created_at, rowid").all(batchId) as Row[]).map(executionRow);
  }
  /** The same of several batches at once. */
  executionsOfBatches(batchIds: readonly string[]): ExecutionRow[] {
    return (this.db.prepare("SELECT * FROM executions WHERE batch_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(batchIds)) as Row[]).map(
      executionRow,
    );
  }
  executionsByIds(ids: readonly string[]): ExecutionRow[] {
    return (this.db.prepare("SELECT * FROM executions WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as Row[]).map(executionRow);
  }
  /** The plans of several batches, each with its strategy's own chain. */
  batchPlans(batchIds: readonly string[]): { id: string; plan: BatchRow["plan"]; chain: ChainKey }[] {
    return (
      this.db
        .prepare("SELECT b.id, b.plan, s.chain FROM batches b JOIN strategies s ON s.id = b.strategy_id WHERE b.id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(batchIds)) as Row[]
    ).map((r) => ({ id: String(r.id), plan: json(r.plan, {}), chain: r.chain as ChainKey }));
  }
  /** Transfers created after the given executions confirmed (at most one forward per parent). */
  childExecutions(parentIds: string[]): ExecutionRow[] {
    if (parentIds.length === 0) return [];
    return (
      this.db
        .prepare(`SELECT * FROM executions WHERE parent_id IN (${parentIds.map(() => "?").join(",")}) ORDER BY created_at, rowid`)
        .all(...parentIds) as Row[]
    ).map(executionRow);
  }
  /**
   * The timeline as references, newest first. Grouped views (everything, buys, failed) show one entry per
   * batch plus whatever has no batch: deposits not yet spent, manual trades, withdrawals. Deposit,
   * forward and withdrawal views list those events one by one. `retriedMoves`: failed transfers only tried again, not among the failed.
   */
  activityFeed(
    q: {
      type: "all" | "deposit" | "buy" | "move" | "forward" | "withdraw" | "failed";
      chain?: string | undefined;
      strategyId?: string | undefined;
      limit: number;
      offset: number;
    },
    retriedMoves: () => string[] = () => [],
  ): { items: FeedRef[]; total: number } {
    const selects: string[] = [];
    const args: (string | number)[] = [];
    const add = (sql: string, params: string[]) => (selects.push(sql), args.push(...params));
    const flat = q.type === "deposit" || q.type === "move" || q.type === "forward" || q.type === "withdraw";

    if (!flat) {
      const where = ["1 = 1"];
      const p: string[] = [];
      // A lane's batch was bought on its own chain (the plan names it); any other on the strategy's.
      if (q.chain) where.push("COALESCE(json_extract(b.plan, '$.lane'), s.chain) = ?"), p.push(q.chain);
      if (q.strategyId) where.push("b.strategy_id = ?"), p.push(q.strategyId);
      if (q.type === "failed")
        // From the few that failed to their batches: asked batch by batch, every one read all that ever failed.
        where.push(
          `b.id IN (SELECT x.batch_id FROM executions x WHERE x.status = 'failed'
             UNION ALL SELECT pe.batch_id FROM executions x JOIN executions pe ON pe.id = x.parent_id WHERE x.status = 'failed')`,
        );
      add(`SELECT 'batch' AS kind, b.id AS id, b.created_at AS at FROM batches b JOIN strategies s ON s.id = b.strategy_id WHERE ${where.join(" AND ")}`, p);
    }

    if (q.type === "all" || q.type === "deposit") {
      const where = ["1 = 1"];
      const p: string[] = [];
      if (q.chain) where.push("d.chain = ?"), p.push(q.chain);
      // A deposit that already funded a batch is shown inside that batch; with a strategy chosen, "already" means that strategy's batch.
      const spent = (strategy: boolean) =>
        `EXISTS (SELECT 1 FROM credits c JOIN batches bb ON bb.id = c.batch_id WHERE c.deposit_id = d.id${strategy ? " AND c.strategy_id = ?" : ""})`;
      if (q.strategyId) {
        where.push("EXISTS (SELECT 1 FROM credits c WHERE c.deposit_id = d.id AND c.strategy_id = ?)");
        p.push(q.strategyId);
        if (q.type === "all") where.push(`NOT ${spent(true)}`), p.push(q.strategyId);
      } else if (q.type === "all") where.push(`NOT ${spent(false)}`);
      // Money of the strategy's own from its other chain is the move's row, not a deposit (engine/lane-holds.ts). While it can't
      // be told apart yet it is listed among everything, never among deposits.
      where.push(q.type === "all" ? "(d.note IS NULL OR d.note NOT LIKE 'lane:%' OR d.note = 'lane:held')" : "(d.note IS NULL OR d.note NOT LIKE 'lane:%')");
      add(`SELECT 'deposit' AS kind, d.id AS id, d.detected_at AS at FROM deposits d WHERE ${where.join(" AND ")}`, p);
    }

    if (q.type === "all" || q.type === "move" || q.type === "failed") {
      // One that ended before anyone approved it (declined, expired) moved no money.
      const where = ["NOT (o.state = 'FAILED' AND o.source_tx_hash IS NULL AND o.approved_by IS NULL)"];
      const p: string[] = [];
      if (q.chain) where.push("(o.source_chain = ? OR o.dest_chain = ?)"), p.push(q.chain, q.chain);
      if (q.strategyId) where.push("o.strategy_id = ?"), p.push(q.strategyId);
      if (q.type === "failed") {
        where.push("o.state IN ('FAILED', 'RECOVERY_REQUIRED', 'REQUOTE_REQUIRED')", "o.id NOT IN (SELECT value FROM json_each(?))");
        p.push(JSON.stringify(retriedMoves()));
      }
      add(`SELECT 'move' AS kind, o.id AS id, COALESCE(o.approved_at, o.created_at) AS at FROM bridge_ops o WHERE ${where.join(" AND ")}`, p);
    }

    if (q.type !== "deposit" && q.type !== "move") {
      const where = ["1 = 1"];
      const p: string[] = [];
      if (q.chain) where.push("e.chain = ?"), p.push(q.chain);
      if (q.strategyId) where.push("e.strategy_id = ?"), p.push(q.strategyId);
      if (q.type === "forward" || q.type === "withdraw") where.push("e.kind = ?"), p.push(q.type);
      else {
        where.push("e.batch_id IS NULL", "NOT EXISTS (SELECT 1 FROM executions pe WHERE pe.id = e.parent_id AND pe.batch_id IS NOT NULL)");
        if (q.type === "buy") where.push("e.kind IN ('auto_buy', 'manual_buy', 'gas_topup')");
        if (q.type === "failed") where.push("e.status = 'failed'");
      }
      add(`SELECT 'execution' AS kind, e.id AS id, e.created_at AS at FROM executions e WHERE ${where.join(" AND ")}`, p);
    }

    return this.feedPage(selects.join(" UNION ALL "), args, q, flat);
  }
  /** A grouped view reads everything to order it, so its page counts along. A flat one stops after the page, and is counted apart. */
  private feedPage(union: string, args: (string | number)[], q: { limit: number; offset: number }, flat: boolean): { items: FeedRef[]; total: number } {
    const count = () => Number((this.db.prepare(`SELECT COUNT(*) c FROM (${union})`).get(...args) as Row).c);
    const rows = this.db
      .prepare(`SELECT kind, id, at${flat ? "" : ", COUNT(*) OVER () AS total_rows"} FROM (${union}) ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset) as Row[];
    const total = flat ? count() : totalOf(rows, q.offset, count);
    return { items: rows.map((r) => ({ kind: r.kind as FeedRef["kind"], id: String(r.id), at: String(r.at) })), total };
  }

  // ---------------- events ----------------

  /**
   * Writes an event. A system event (not financial, not security) that repeats one written in the last 15 minutes under the same
   * group key adds to that row (count, last time, the wallets it touched) instead of another row; so does any event given an explicit
   * `data.groupKey` (an API key's repeated refusals). Everything else is a row of its own.
   */
  insertEvent(level: EventEntry["level"], type: string, message: string, data: Record<string, unknown> | null): EventEntry {
    const ts = now();
    const category = eventCategory(type, level);
    const groupKey =
      typeof data?.groupKey === "string"
        ? data.groupKey
        : category === "system" && level !== "info"
          ? `${type}|${level}|${message.replace(/[1-9A-HJ-NP-Za-km-z]{24,}|0x[0-9a-fA-F]{8,}|\d+(\.\d+)?/g, "#")}`
          : null;
    if (groupKey) {
      const since = new Date(Date.now() - EVENT_GROUP_MS).toISOString();
      const row = this.db.prepare("SELECT * FROM events WHERE group_key = ? AND COALESCE(last_ts, ts) >= ? ORDER BY id DESC LIMIT 1").get(groupKey, since) as
        | Row
        | undefined;
      if (row) {
        const prev = json<Record<string, unknown> | null>(row.data, null) ?? {};
        const wallets = new Set([...((prev.wallets as string[] | undefined) ?? []), ...(typeof data?.walletId === "string" ? [data.walletId] : [])]);
        const merged = { ...prev, ...data, ...(wallets.size ? { wallets: [...wallets].slice(0, 50) } : {}) };
        this.db
          .prepare("UPDATE events SET count = count + 1, last_ts = ?, message = ?, data = ? WHERE id = ?")
          .run(ts, message, JSON.stringify(merged), Number(row.id));
        return eventRow({ ...row, count: Number(row.count) + 1, last_ts: ts, message, data: JSON.stringify(merged) });
      }
    }
    const stored = groupKey && typeof data?.walletId === "string" ? { ...data, wallets: [data.walletId] } : data;
    const res = this.db
      .prepare("INSERT INTO events (ts, level, type, message, data, group_key) VALUES (?, ?, ?, ?, ?, ?)")
      .run(ts, level, type, message, stored ? JSON.stringify(stored) : null, groupKey);
    return { id: Number(res.lastInsertRowid), ts, level, type, message, data: stored, category, count: 1, lastTs: null };
  }
  /** The `executor.timing` events of one batch's transactions (engine/step-timing.ts), written since `since` (the batch's start). */
  timingEvents(batchId: string, since: string): Record<string, unknown>[] {
    const rows = this.db
      .prepare("SELECT data FROM events WHERE type = 'executor.timing' AND ts >= ? AND json_extract(data, '$.batchId') = ? ORDER BY id")
      .all(since, batchId) as Row[];
    return rows.map((r) => json<Record<string, unknown> | null>(r.data, null)).filter((d): d is Record<string, unknown> => d !== null);
  }

  listEvents(q: { level?: string; type?: string; category?: EventCategory; limit: number; beforeId?: number }): EventEntry[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.level) where.push("level = ?"), args.push(q.level);
    if (q.type) where.push("type = ?"), args.push(q.type);
    if (q.beforeId) where.push("id < ?"), args.push(q.beforeId);
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    // The category is worked out from type and level: read a little more and filter, up to the limit.
    const limit = q.category ? Math.min(q.limit * 5, 2_500) : q.limit;
    const rows = (this.db.prepare(`SELECT * FROM events ${w} ORDER BY id DESC LIMIT ?`).all(...args, limit) as Row[]).map(eventRow);
    return (q.category ? rows.filter((e) => e.category === q.category) : rows).slice(0, q.limit);
  }
  /**
   * Keeps the newest `keep` events and, with `maxAgeDays` > 0, drops operational entries older than that. Audit entries
   * (type *.audit: sign-in wallets, data sources) are only ever trimmed by the row cap. Returns how many rows went.
   */
  pruneEvents(keep: number, maxAgeDays = 0): number {
    // API-key audit entries are capped on their own: a key that floods them must never push out the vault's, sign-in's or
    // settings' audit entries, nor the operational log. Each set keeps its newest keep + 1 rows.
    const cap = (filter: string, n: number) =>
      Number(
        this.db
          .prepare(`DELETE FROM events WHERE ${filter} AND id < COALESCE((SELECT id FROM events WHERE ${filter} ORDER BY id DESC LIMIT 1 OFFSET ?), 0)`)
          .run(n).changes,
      );
    let deleted = cap("type NOT IN ('apikey.audit', 'withdraw.apikey', 'fund.apikey')", keep);
    // What keys sent, and what they put into strategies, apart from their other calls and from each other: no flood pushes another out.
    for (const type of ["apikey.audit", "withdraw.apikey", "fund.apikey"]) deleted += cap(`type = '${type}'`, Math.min(keep, APIKEY_AUDIT_MAX_ROWS));
    if (maxAgeDays > 0) {
      const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();
      // ids grow with time, so the first recent row marks the boundary; the scan stops there instead of reading the whole table.
      const recent = this.db.prepare("SELECT id FROM events WHERE ts >= ? ORDER BY id LIMIT 1").get(cutoff) as Row | undefined;
      const below = recent ? Number(recent.id) : Number.MAX_SAFE_INTEGER;
      deleted += Number(
        this.db.prepare("DELETE FROM events WHERE id < ? AND type NOT LIKE '%.audit' AND type NOT IN ('withdraw.apikey', 'fund.apikey')").run(below).changes,
      );
    }
    return deleted;
  }
}

// ---------------- row types & mappers ----------------

export interface WalletRow extends Wallet {
  /** For keySource "contract": the sealed OPERATOR key (the vault itself has no key). */
  secret: Uint8Array | null;
  hdIndex: number | null;
}

/** Stored vault metadata: { owner, operator, salt, deployed }. */
export interface VaultMeta {
  owner: string;
  operator: string;
  salt: string;
  deployed: boolean;
  /** Owner's spending caps (USD), converted to token units whenever the policy is synced. */
  maxTradeUsd?: number;
  maxDayUsd?: number;
  maxSlippageBps?: number;
}
function vaultView(v: unknown): Wallet["vault"] {
  const m = json<VaultMeta | null>(v, null);
  return m ? { owner: m.owner, operator: m.operator, deployed: m.deployed } : null;
}
export function vaultMeta(store: Store, walletId: string): VaultMeta | null {
  const row = store.db.prepare("SELECT vault FROM wallets WHERE id = ?").get(walletId) as Row | undefined;
  return json<VaultMeta | null>(row?.vault, null);
}
export function setVaultMeta(store: Store, walletId: string, meta: VaultMeta): void {
  store.db.prepare("UPDATE wallets SET vault = ? WHERE id = ?").run(JSON.stringify(meta), walletId);
}
function walletRow(r: Row): WalletRow {
  const secret = r.secret ? new Uint8Array(r.secret as Uint8Array) : null;
  return {
    id: String(r.id),
    chain: r.chain as ChainKey,
    address: String(r.address),
    label: String(r.label),
    role: r.role as Wallet["role"],
    hasKey: secret !== null,
    keySource: r.key_source as Wallet["keySource"],
    derivationPath: str(r.derivation_path),
    vault: vaultView(r.vault),
    enabled: Boolean(r.enabled),
    createdAt: String(r.created_at),
    secret,
    hdIndex: num(r.hd_index),
  };
}
export function publicWallet(w: WalletRow): Wallet {
  const { secret: _secret, hdIndex: _hd, ...rest } = w;
  return rest;
}

/** A stored quote that no longer fits the schema (written by another version) reads as none rather than breaking the list. */
function quoteOf(raw: unknown): MarketQuote | null {
  const parsed = MarketQuote.safeParse(json(raw, null));
  return parsed.success ? parsed.data : null;
}

function tokenRow(r: Row): Token {
  return {
    chain: r.chain as ChainKey,
    assetClass: (r.asset_class ?? "crypto") as Token["assetClass"],
    stock: json(r.stock, null),
    address: String(r.address),
    symbol: String(r.symbol),
    name: readableTokenName(String(r.symbol), String(r.name)),
    decimals: Number(r.decimals),
    logoUrl: str(r.logo_url),
    sources: json(r.sources, []),
    verified: Boolean(r.verified),
    favorite: Boolean(r.favorite),
    tags: json(r.tags, []),
    market: json(r.market, null),
    risk: json(r.risk, null),
    rank: num(r.mcap_rank),
    coingeckoId: str(r.coingecko_id),
    quote: quoteOf(r.quote),
    marketCheckedAt: str(r.market_checked_at),
    updatedAt: String(r.updated_at),
  };
}

export interface CreditRow {
  id: string;
  strategyId: string;
  walletId: string;
  depositId: string | null;
  asset: string;
  amount: string;
  /** Test money (a simulated deposit, or a simulated buy that gave its money back). */
  simulated: boolean;
  /** The token this money is kept for (policy "keep"), or null: any leg may spend it. */
  reservedFor: string | null;
  /** Where a reservation came from: the buy that gave the money back, or the batch that kept it (to tell a stale plan). */
  sourceExecutionId?: string | null;
  sourceBatchId?: string | null;
  /** The conversion whose output this money is (see engine/conversion.ts). */
  convertedFrom?: string | null;
  /** The chain whose lane this money is owed to (it landed on another chain's wallet), or `cash`; null: it is spent where it is. */
  reservedForLane?: LaneReservation | null;
  createdAt: string;
}

/** What the scheduler stored when it planned a batch (see BatchScheduler.commit). */
export interface StoredPlan {
  legs?: { token: string; shareBps: number; targetWeightBps: number; basketToken?: string }[];
  feeEstimateUsd?: number | null;
  simulated?: boolean;
  cashKeptUsd?: number;
  gasTopUp?: string | null;
  /** The plan-relevant configuration the batch was planned with (engine/replan.ts); absent on batches from older versions. */
  configFingerprint?: string;
  /** What the strategy owed its tokens when the batch was planned (engine/replan.ts allocationFingerprint); absent on older batches. */
  allocationFingerprint?: string;
  /** Tokens whose share waits for their venue's smallest order: their weights in the whole baskets, and the other terms it is kept under (engine/replan.ts). A batch stored by an earlier build may lack the weights. */
  venueHolds?: { weights?: Record<string, number[]>; terms: string };
  /** Legs that bought nothing: their share went back to the pot, reserved for its token. */
  held?: string[];
  /** The chain of the lane that made the batch, for a lane other than the strategy's own (absent: the strategy's own lane). */
  lane?: ChainKey;
}
export interface BatchRow {
  id: string;
  strategyId: string;
  basketId: string | null;
  totalUsd: number | null;
  plan: StoredPlan;
  createdAt: string;
}
export interface BatchCreditRow extends CreditRow {
  sourceExecutionId: string | null;
  transferredFrom: string | null;
  note: string | null;
}
/** A timeline entry before it is loaded: what it is and when it happened. */
export interface FeedRef {
  kind: "batch" | "deposit" | "execution" | "move";
  id: string;
  at: string;
}

function basketRow(r: Row): Basket {
  const config = json<Omit<BasketInput, "name" | "chain">>(r.config, {} as never);
  return { ...config, id: String(r.id), name: String(r.name), chain: r.chain as ChainKey, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

/**
 * A strategy as the engine reads it. `lane` and `primary` are set only on a lane view (engine/lanes.ts): the strategy as one
 * chain of its lanes sees it, with that chain's wallet. `primary` keeps what the strategy itself is (its own wallet, DEX and destination), so
 * the configuration fingerprint is the same whichever lane computes it. `removedAt`: only the history reads it (strategyRecords).
 */
export type StrategyRow = Omit<Strategy, "state" | "lanes"> & {
  removedAt?: string;
  lane?: ChainKey;
  primary?: { chain: ChainKey; walletId: string; dex: Strategy["dex"]; destination: Strategy["destination"] };
};
function strategyRow(r: Row): StrategyRow {
  const config = json<Omit<StrategyInput, "name" | "enabled" | "walletId">>(r.config, {} as never);
  // Configs saved before direct delivery have no policy: they keep buying to the wallet and forwarding afterwards.
  const destination: StrategyInput["destination"] =
    config.destination?.mode === "forward"
      ? { ...config.destination, delivery: config.destination.delivery ?? "forward" }
      : (config.destination ?? { mode: "hold" });
  // Every row has catchUpBps since migration v9; resolving again only guards a config written around it.
  const catchUpBps = catchUpOf(config);
  // Configs from before the pricing policy have only the stock rules: the policy they stand for is read from them. Fields missing
  // altogether read as the strictest rule.
  const stock = stockRulesWithPolicy(
    {
      ...config.stockRules,
      tradingHours: config.stockRules?.tradingHours ?? "market_hours",
      closedMarket: config.stockRules?.closedMarket ?? "wait",
      // Saved before the last-close limit existed: it was off. The API schema requires the key, so a missing one broke GET /api/strategies.
      maxLastClosePremiumPct: config.stockRules?.maxLastClosePremiumPct ?? null,
    },
    config.pricingPolicy,
  );
  return {
    ...config,
    // Configs from before these policies: money of a token that can't be bought stays for it; closed-market stock buys wait.
    unavailableFunds: config.unavailableFunds ?? "keep",
    // Saved before the setting existed: what such a strategy always did is "instant".
    executionMode: config.executionMode ?? "instant",
    // Saved before fee policies: every buy held to maxFeePct on its own, as always.
    feePolicy: config.feePolicy ?? "individual",
    maxLegFeePct: config.maxLegFeePct ?? null,
    onClose: config.onClose ?? "ask",
    // Saved before the setting existed. It loosens no limit: only how long a refused swap is tried again within them.
    retryMinutes: config.retryMinutes ?? 30,
    // Saved before the setting existed: a batch never waited for a cheaper network fee.
    gasWaitHours: config.gasWaitHours ?? 0,
    depositChains: config.depositChains ?? [],
    stockRules: stock.rules,
    pricingPolicy: stock.policy,
    catchUpBps,
    rebalance: rebalanceOf(catchUpBps),
    destination,
    id: String(r.id),
    name: String(r.name),
    enabled: Boolean(r.enabled),
    // Refined by the API view (draft vs paused, closing vs settlement_pending); open/closing/archived is what gates changes.
    lifecycle: r.lifecycle === "archived" ? "archived" : r.lifecycle === "closing" ? "closing" : r.enabled ? "active" : "paused",
    closedAt: r.closed_at ? String(r.closed_at) : null,
    ...(r.removed_at ? { removedAt: String(r.removed_at) } : {}),
    laneTransfers: r.lane_transfers === undefined ? true : Number(r.lane_transfers) !== 0,
    walletId: String(r.wallet_id),
    chain: r.chain as ChainKey,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export interface DepositRow extends Omit<Deposit, "symbol" | "decimals"> {
  blockTime: number | null;
  note: string | null;
}
function depositRow(r: Row): DepositRow {
  return {
    id: String(r.id),
    chain: r.chain as ChainKey,
    walletId: String(r.wallet_id),
    txHash: String(r.tx_hash),
    logIndex: Number(r.log_index),
    asset: String(r.asset),
    amount: String(r.amount),
    fromAddress: str(r.from_address),
    blockNumber: String(r.block_number),
    blockTime: num(r.block_time),
    status: r.status as Deposit["status"],
    note: str(r.note),
    usdValue: num(r.usd_value),
    simulated: Boolean(r.simulated),
    detectedAt: String(r.detected_at),
  };
}

/** One signed transaction of an execution, persisted before broadcast. */
export interface TxRecord {
  label: string;
  signed: SignedTx;
  state: "signed" | "submitted" | "confirmed" | "failed" | "expired";
  fee?: string;
  amountOut?: string | null;
  lastBroadcastAt?: number;
  /** Unix ms of the first attempt to send it. From then on a node may hold it, even if that call failed (see Executor.tick). */
  sentAt?: number;
  /** Unix ms of the signature. */
  signedAt?: number;
  /** The swap transaction only: what it spends if it lands, whatever a later attempt was planned for. */
  amountIn?: string;
  /**
   * The swap transaction only: how its output was routed when it was signed, and who it pays. Kept with the transaction, so a
   * tx that lands after it was given up on (or after a restart) is read by what it really was, not by what a later attempt chose.
   */
  delivery?: DeliveryMode;
  recipient?: string;
  /** A preparation tx (e.g. opening the recipient's token account): once it lands the execution is quoted again. */
  requoteAfter?: boolean;
  /** Rent this tx locks in an account owned by the recipient, native base units (a deposit, not a fee). */
  rentNative?: string;
  /** Work that shared the wallet with others (ADR 0015): the chain coin its fee and account rent may take, claimed until it settles. */
  coinClaim?: string;
  /** A transaction that several forwards share (ADR 0015): the executions it carries. Each of them stores it, and settles with it. */
  sweep?: string[];
  /** Consecutive "expired" answers so far; the tx is only given up on after several, spaced apart (see Executor.track). */
  expiredChecks?: number;
  lastExpiredCheckAt?: number;
  /** Expired, and the chain proved it never landed and never can (engine/stuck.ts): its money is unspent, not uncertain. */
  neverLanded?: true;
}

export interface ExecutionRow extends Execution {
  params: Record<string, unknown>;
  quote: unknown;
  txs: TxRecord[];
  nextAttemptAt: number;
  /** Planned now, may not run before this time (ISO); the daily caps count it on this day. Null: may run at once. */
  notBefore: string | null;
}
export const COLUMNS_BUT_QUOTE = `id, kind, mode, status, chain, wallet_id, deposit_id, strategy_id, batch_id, parent_id, asset_in, asset_out, amount_in,
  expected_out, min_out, actual_out, to_address, dex, route, price_impact_bps, usd_value, tx_hash, fee_native, fee_usd, error, attempts, created_at,
  updated_at, delivery, params, txs, next_attempt_at, not_before, confirmed_at`;
function executionRow(r: Row): ExecutionRow {
  return {
    id: String(r.id),
    kind: r.kind as Execution["kind"],
    mode: r.mode as Execution["mode"],
    status: r.status as ExecutionStatus,
    chain: r.chain as ChainKey,
    walletId: String(r.wallet_id),
    depositId: str(r.deposit_id),
    strategyId: str(r.strategy_id),
    batchId: str(r.batch_id),
    parentId: str(r.parent_id),
    assetIn: String(r.asset_in),
    assetOut: str(r.asset_out),
    amountIn: String(r.amount_in),
    expectedOut: str(r.expected_out),
    minOut: str(r.min_out),
    actualOut: str(r.actual_out),
    toAddress: str(r.to_address),
    dex: str(r.dex),
    route: str(r.route),
    priceImpactBps: num(r.price_impact_bps),
    usdValue: num(r.usd_value),
    txHash: str(r.tx_hash),
    feeNative: str(r.fee_native),
    feeUsd: num(r.fee_usd),
    error: str(r.error),
    attempts: Number(r.attempts),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    delivery: str(r.delivery) as DeliveryMode | null,
    params: json(r.params, {}),
    quote: json(r.quote, null),
    txs: json(r.txs, []),
    nextAttemptAt: Number(r.next_attempt_at),
    notBefore: str(r.not_before),
  };
}
export function publicExecution(e: ExecutionRow): Execution {
  const { params, quote: _q, txs, nextAttemptAt, notBefore: _b, ...rest } = e;
  const sum = (values: (string | undefined)[]): string | null => {
    const known = values.filter((v): v is string => v !== undefined);
    return known.length ? known.reduce((a, v) => a + BigInt(v), 0n).toString() : null;
  };
  return {
    ...rest,
    // Redacted on read, whatever an older or another path stored (the executor stores errorMessage(), already redacted).
    error: rest.error === null ? null : redactSecrets(rest.error),
    deliveryPolicy: (params.delivery as DeliveryPolicy | undefined) ?? null,
    outMeasured: typeof params.outMeasured === "boolean" ? params.outMeasured : null,
    rentNative: sum(txs.filter((t) => t.state === "confirmed").map((t) => t.rentNative)),
    approveFeeNative: sum(txs.filter((t) => t.label.startsWith("approve") && t.fee !== undefined).map((t) => t.fee)),
    note: typeof params.note === "string" ? params.note : null,
    ...lifecycleOf(e.status, params, txs.length, e.error, e.attempts, e.kind),
    retry: retryStateOf(e.status, params, nextAttemptAt),
  };
}

/** What a buy's last quote said of its swap (params.swapRoute): who spends the input token, and the gas it uses (EVM). */
export interface SwapRoute {
  router: string;
  gas?: number;
  /** How the buy that took this quote handed its output over: paid to the recipient by the swap, or sent on from the wallet. */
  delivery?: "direct" | "forward";
}
/** How long a plan believes the gas a route was seen to use: routes change by the hour, and a fresh quote corrects it. */
export const GAS_SEEN_FOR_MS = 6 * 3_600_000;
export const swapRouteOf = (params: Record<string, unknown>): SwapRoute | null => (params.swapRoute as SwapRoute | undefined) ?? null;

/** What a buy's swap was built to pay (params.builtFee), on a chain whose transaction names its whole fee (Solana). */
export interface SeenFee {
  /** The whole network fee of the built swap, native base units. */
  fee: bigint;
  level: FeeLevel;
  /** Unix ms. */
  at: number;
  /** The buy confirmed: the fee was paid. */
  paid: boolean;
  /** The fee limit refused it, built twice. */
  refused: boolean;
}

/** What the executor keeps of a buy it is trying again after the market refused its swap (params.marketRetry). */
export interface MarketRetry {
  count: number;
  /** Unix ms: past it the buy gives its money back. Moves on by whatever the buy waited beyond its own pauses. */
  until: number;
  /** Unix ms: when the next try was to start, or the last one started: what passes after it is a wait for something else. */
  due?: number;
}
export function marketRetryOf(params: Record<string, unknown>): MarketRetry | null {
  const r = params.marketRetry as Partial<MarketRetry> | undefined;
  return typeof r?.count === "number" && typeof r.until === "number"
    ? { count: r.count, until: r.until, ...(typeof r.due === "number" ? { due: r.due } : {}) }
    : null;
}
function retryStateOf(status: ExecutionStatus, params: Record<string, unknown>, nextAttemptAt: number): Execution["retry"] {
  const r = marketRetryOf(params);
  if (!r || status === "confirmed" || status === "cancelled") return null;
  return {
    count: r.count,
    nextAt: status === "pending" ? new Date(nextAttemptAt).toISOString() : null,
    until: new Date(r.until).toISOString(),
  };
}

/** The derived lifecycle fields of an execution (see Execution.phase and fundsStatus). */
function lifecycleOf(
  status: ExecutionStatus,
  params: Record<string, unknown>,
  signedTxs: number,
  error: string | null,
  attempts: number,
  kind: Execution["kind"],
): Pick<Execution, "phase" | "transactionSubmitted" | "fundsStatus" | "errorCode" | "errorDetail" | "dvfCode" | "groupId" | "limitHit" | "swapFailure"> {
  const swapFailure = SwapFailure.safeParse(params.swapFailure).data ?? null;
  const waiting = typeof params.rpcWaitSince === "number" ? "rpc" : params.waitingFor;
  const phase: NonNullable<Execution["phase"]> =
    status === "pending"
      ? waiting === "rpc"
        ? "WAITING_FOR_RPC"
        : waiting === "gas"
          ? "WAITING_FOR_GAS"
          : waiting === "vault"
            ? "WAITING_FOR_VAULT"
            : attempts === 0 && !error
              ? "CREATED"
              : "VALIDATING"
      : status === "quoted"
        ? "VALIDATING"
        : status === "simulated"
          ? "READY_TO_SIGN"
          : status === "signed"
            ? "SIGNED"
            : status === "submitted"
              ? "CONFIRMING"
              : status === "confirmed"
                ? "CONFIRMED"
                : status === "failed"
                  ? "FAILED"
                  : status === "cancelled"
                    ? "CANCELLED"
                    : status === "skipped"
                      ? "SKIPPED"
                      : "HELD";
  const transfer = kind === "withdraw" || kind === "forward";
  const fundsStatus: Execution["fundsStatus"] = !transfer
    ? null
    : status === "confirmed"
      ? "TRANSFERRED"
      : signedTxs === 0
        ? "NOT_SENT"
        : status === "signed" || status === "submitted"
          ? "IN_FLIGHT"
          : "UNVERIFIED";
  return {
    phase,
    transactionSubmitted: signedTxs > 0,
    fundsStatus,
    errorCode: typeof params.errorCode === "string" ? params.errorCode : null,
    errorDetail: typeof params.errorDetail === "string" ? redactSecrets(params.errorDetail) : null,
    // A success or a cancel is not a failure, whatever text it kept.
    dvfCode:
      status === "confirmed" || status === "cancelled"
        ? null
        : executionErrorCode({ error, errorCode: typeof params.errorCode === "string" ? params.errorCode : null, swapFailure }),
    groupId: typeof params.groupId === "string" ? params.groupId : null,
    swapFailure,
    limitHit: status === "confirmed" || status === "cancelled" ? null : (LimitHit.safeParse(params.limitHit).data ?? null),
  };
}

export interface NewExecution {
  kind: Execution["kind"];
  mode: Execution["mode"];
  status: ExecutionStatus;
  chain: ChainKey;
  walletId: string;
  depositId: string | null;
  strategyId: string | null;
  parentId: string | null;
  batchId?: string | null;
  assetIn: string;
  assetOut: string | null;
  amountIn: string;
  toAddress: string | null;
  params?: Record<string, unknown>;
  /** See ExecutionRow.notBefore. */
  notBefore?: string | null;
  /** Unix ms; the executor does not pick the execution up before it. */
  nextAttemptAt?: number;
  /** Why it waits, for the owner (shown with the execution). */
  error?: string | null;
}
export interface ExecutionPatch {
  status: ExecutionStatus;
  mode: Execution["mode"];
  amountIn: string;
  expectedOut: string | null;
  minOut: string | null;
  actualOut: string | null;
  dex: string | null;
  route: string | null;
  priceImpactBps: number | null;
  usdValue: number | null;
  quote: unknown;
  txs: TxRecord[];
  txHash: string | null;
  feeNative: string | null;
  feeUsd: number | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: number;
  notBefore: string | null;
  /** The mode this buy's output is routed with, written with the quote before anything is signed. */
  delivery: DeliveryMode | null;
  /** Only before signing: a stock buy turned into its conversion (engine/conversion.ts) buys the hub asset instead. */
  assetOut: string;
}

/** Whether a token can be bought on a chain right now (see engine/asset-health.ts). */
export interface AssetStatusRow {
  chain: ChainKey;
  asset: string;
  state: "available" | "unavailable";
  /** Machine-readable reason (no_route, no_reference_price, price_impact, …), null when available. */
  reasonCode: string | null;
  reason: string | null;
  /** The failure class of the last error (see engine/errors.ts). */
  errorClass: string | null;
  /** Consecutive failures; reset by a confirmed buy. Sets the backoff. */
  failures: number;
  /** Unix ms: no buy of it is planned before this. */
  nextCheckAt: number;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
  updatedAt: string;
  /** The numbers behind the hold, where it has some (see AssetHoldDetail). */
  detail?: AssetHoldDetail | null;
}
/**
 * premium: the premium found over the share price, %. independent_price: about the smallest buy that would pass, USD. buyUsd: what the
 * refused buy was worth.
 */
export interface AssetHoldDetail {
  buyUsd?: number;
  premiumPct?: number;
  minUsd?: number;
  limitHit?: LimitHit;
}
function holdDetail(v: unknown): AssetHoldDetail | null {
  if (typeof v !== "string" || v === "") return null;
  try {
    const o = JSON.parse(v) as Record<string, unknown>;
    const out: AssetHoldDetail = {};
    if (typeof o.premiumPct === "number" && Number.isFinite(o.premiumPct)) out.premiumPct = o.premiumPct;
    if (typeof o.minUsd === "number" && Number.isFinite(o.minUsd)) out.minUsd = o.minUsd;
    if (typeof o.buyUsd === "number" && Number.isFinite(o.buyUsd)) out.buyUsd = o.buyUsd;
    const hit = LimitHit.safeParse(o.limitHit);
    if (hit.success) out.limitHit = hit.data;
    return out;
  } catch {
    return null;
  }
}
function assetStatusRow(r: Row): AssetStatusRow {
  return {
    chain: r.chain as ChainKey,
    asset: String(r.asset),
    state: r.state === "unavailable" ? "unavailable" : "available",
    reasonCode: str(r.reason_code),
    reason: str(r.reason),
    errorClass: str(r.error_class),
    failures: Number(r.failures),
    nextCheckAt: Number(r.next_check_at),
    lastFailureAt: str(r.last_failure_at),
    lastSuccessAt: str(r.last_success_at),
    updatedAt: String(r.updated_at),
    detail: holdDetail(r.detail),
  };
}

export interface RunRow {
  id: string;
  strategyId: string;
  status: "planned" | "confirmed" | "executing" | "done" | "expired" | "superseded";
  plan: Record<string, unknown>;
  planHash: string;
  expiresAt: number;
  createdBy: string;
  confirmedBy: string | null;
  batchId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
function runRow(r: Row): RunRow {
  return {
    id: String(r.id),
    strategyId: String(r.strategy_id),
    status: r.status as RunRow["status"],
    plan: json(r.plan, {}),
    planHash: String(r.plan_hash),
    expiresAt: Number(r.expires_at),
    createdBy: String(r.created_by),
    confirmedBy: str(r.confirmed_by),
    batchId: str(r.batch_id),
    error: str(r.error),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Repeats of one system event within this window are one row. */
const EVENT_GROUP_MS = 15 * 60_000;
/** Most API-key audit rows kept (their own cap, below the table's): refused calls are folded per key, so this is weeks of writes. */
const APIKEY_AUDIT_MAX_ROWS = 10_000;

function eventRow(r: Row): EventEntry {
  const level = r.level as EventEntry["level"];
  const type = String(r.type);
  return {
    id: Number(r.id),
    ts: String(r.ts),
    level,
    type,
    message: String(r.message),
    data: json(r.data, null),
    category: eventCategory(type, level),
    count: r.count === undefined || r.count === null ? 1 : Number(r.count),
    lastTs: r.last_ts ? String(r.last_ts) : null,
  };
}
