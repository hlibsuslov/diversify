import {
  type CatalogSource,
  CATALOG_SOURCE_NAME,
  isLookalike,
  CHAINS,
  COMMODITY_TOKENS,
  executablePrices,
  independentPrice,
  knownSharesPerToken,
  MAINNET_CHAINS,
  NATIVE,
  normalizeAsset,
  TRUSTED_STOCK_PROVIDERS,
  type ChainKey,
  type MarketQuote,
  type PegReading,
  type PriceBasis,
  type PriceStatus,
  type PriceVerdict,
  type PricingPolicy,
  type ProviderStatus,
  type StockProvider,
  type Token,
  type TokenMarket,
  type TokenPricing,
  type TokenRisk,
  type Tradability,
  type Witness,
  witnessesOf,
  readableTokenName,
  OWNER_PICKED_COINGECKO_ID,
} from "@diversify/shared";
import { MOCK_TOKENS } from "../chains/mock/driver.ts";
import type { ChainRegistry } from "../chains/registry.ts";
import { errorMessage } from "../chains/registry.ts";
import type { MintControls, RiskFlag, UiMultiplier } from "../chains/types.ts";
import { PriceWitnessStore } from "../db/price-witness-store.ts";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";
import type { PricingCheck } from "./pricing-check.ts";
import { Breaker } from "../lib/backoff.ts";
import { lastPriced } from "../market/shares.ts";
import { FUNDS_RETRY_MS, FUNDS_TTL_MS, FundDirectory } from "./funds.ts";
import { BACKPACK_COINGECKO_ID, fetchBackpackStocks } from "./providers/backpack.ts";
import { BSTOCKS_LIST_URL, fetchBStocks } from "./providers/bstocks.ts";
import { fetchCoinGeckoTop, type CoinGeckoOptions, type RankedAsset, type RankedChain } from "./providers/coingecko.ts";
import { fetchLlamaPrices, LLAMA_BATCH } from "./providers/defillama.ts";
import { fetchMarketData } from "./providers/dexscreener.ts";
import { chunk } from "./providers/http.ts";
import { fetchOndoStocks } from "./providers/ondo.ts";
import { fetchTokenList, type StockSeed } from "./providers/tokenLists.ts";
import { fetchXStockMultiplier, fetchXStocks } from "./providers/xstocks.ts";
import { SourceTries } from "./source-health.ts";
import { PythReference, ReferencePriceService, XStocksReference, type ReferenceFailureCode, type ReferenceQuote } from "./reference-prices.ts";

const MARKET_STALE_MS = 10 * 60_000;
const STORED_PRICE_MAX_AGE_MS = 24 * 60 * 60_000;
/** DefiLlama's price is asked for again this long after the last answer: soon while the token has no believed price, else now and then. */
const WITNESS_DUE_MS = { doubted: 5 * 60_000, believed: 60 * 60_000 } as const;
/** A buy may be waiting for the price: an independent source that is slower than this is left out. */
const WITNESS_TIMEOUT_MS = 5_000;
/** A coin's peg is asked of DefiLlama at most this often: the funder's rounds are seconds apart, a peg is not. */
const PEG_ASK_MS = 60_000;
const NO_PRICE: PriceVerdict = { status: "unproven", priceUsd: null, by: [], seenUsd: null, pool: null };
/** How often a token's count of shares is read for its price's sake, and how many tokens at most in one refresh. */
const SHARES_DUE_MS = 60 * 60_000;
const SHARES_PER_REFRESH = 6;
const REFERENCE_TTL_MS = 5 * 60_000;
/** CoinGecko ranks move slowly and the API is rate limited: refresh once a day. */
const RANKS_TTL_MS = 24 * 3_600_000;
const RANKS_SYNCED_KEY = "tokens.ranksSyncedAt";
/** The downloaded ranking, kept until a sync finishes: an interrupted run (stopped container) resumes without the 4 MB download. */
const RANKS_CACHE_KEY = "tokens.ranksTop";
/** A new ranking with fewer contracts on a chain than this share of the ones ranked now is taken for a cut answer (the count, not which). */
const MIN_RANKS_KEPT = 0.9;
/** When CoinGecko's market figures were last written (the rank sync and the market sweep both write them). */
export const QUOTES_SWEPT_KEY = "market.coingeckoSweptAt";
/** The issuers' stock lists change slowly and cost ~18 MB: read as often as the ranks, and no sooner than this after a try that failed. */
const STOCKS_RETRY_MS = 6 * 3_600_000;
const STOCKS_SYNCED_KEY = "tokens.stocksSyncedAt";
const STOCKS_TRIED_KEY = "tokens.stocksTriedAt";
const STOCK_SOURCES = ["xstocks", "ondo", "bstocks", "backpack"] as const satisfies readonly StockProvider[];
type StockSource = (typeof STOCK_SOURCES)[number];
/** A list with less than this part of the issuer's known tokens is a cut one: what it lacks says nothing. */
const MIN_LISTED = 0.9;
/** Unless the issuer retired them: this many reads, each this long after the one before, that lack the same tokens are believed. */
const SHORT_READS = 3;
const SHORT_AGAIN_MS = 24 * 3_600_000;
const SHORT_KEY = "tokens.stocksShort";
/** Reads of a source's list that were too short: the first and the last one counted, how many, and what every one of them lacked. */
interface ShortReads {
  first: string;
  last: string;
  reads: number;
  lacks: string[];
}
/** Refused entries of the issuers' lists already told, by source. */
const REFUSED_KEY = "tokens.stocksRefused";
/** Tokens one whole read lacked, and since when. Missing again this much later, a token is told to be off the list. */
const MISSED_KEY = "tokens.stocksMissed";
const MISSED_AGAIN_MS = 3_600_000;
/** A source is old when its last good read is this many times its own pace ago. */
const OLD_AFTER = 2;
/** xStocks symbols one sync may newly read as "only taken back": 10 were in all on 2026-12-22, and they come a few at a time. */
const MAX_NEWLY_CLOSED = 20;
/** How CoinGecko's id names each issuer's tokens: all 4,068 stock tokens it lists have it, and no list of an issuer writes it (read 2026-12-22). */
const COINGECKO_ISSUER: Partial<Record<StockProvider, RegExp>> = {
  xstocks: /xstock|backed/,
  ondo: /ondo-/,
  bstocks: /bstock/,
  backpack: BACKPACK_COINGECKO_ID,
};
const RANKED_CHAINS = MAINNET_CHAINS as readonly RankedChain[];

/** Why a token has no reference price now: a code for the hold, the words, the check that said no, and when to look again if known. */
export interface ReferenceFailure {
  code: ReferenceFailureCode;
  reason: string;
  untilMs?: number;
  check: PricingCheck;
}

/** Token catalog: token lists + on-chain metadata + market data + safety analysis, cached in SQLite. */
export class TokenCatalog {
  private store: Store;
  private chains: ChainRegistry;
  private bus: EventBus;
  private coingecko: Omit<CoinGeckoOptions, "onError">;
  private ranksTtlMs: number;
  private ranksSync: Promise<number> | null = null;
  /** Reference share prices of tokenized stocks: the issuer API, and Pyth with an API key (see reference-prices.ts). */
  readonly references: ReferencePriceService;
  readonly funds: FundDirectory;
  private readonly priceWitnesses: PriceWitnessStore;
  private readonly llama = new Breaker({ threshold: 2, baseMs: 60_000, capMs: 15 * 60_000 });
  /** When a token's share count was last read for its price's sake (ms). */
  private readonly sharesReadAt = new Map<string, number>();
  private readonly tries: SourceTries;
  private referenceFailures = new Map<string, ReferenceFailure>();
  /** Prices being asked for now (chain:address): everyone who needs one waits for the same request. */
  private readonly priceReads = new Map<string, Promise<unknown>>();

  constructor(
    store: Store,
    chains: ChainRegistry,
    bus: EventBus,
    opts: { coingecko?: Omit<CoinGeckoOptions, "onError">; ranksTtlMs?: number; pyth?: { apiKey?: string; baseUrl?: string } } = {},
  ) {
    this.references = new ReferencePriceService(store, [new XStocksReference(), new PythReference(opts.pyth ?? {})]);
    this.store = store;
    this.priceWitnesses = new PriceWitnessStore(store);
    this.chains = chains;
    this.bus = bus;
    this.funds = new FundDirectory(store, bus);
    this.tries = new SourceTries(store);
    this.coingecko = opts.coingecko ?? {};
    this.ranksTtlMs = opts.ranksTtlMs ?? RANKS_TTL_MS;
  }

  /** Seeds the simulator tokens and, if enabled, public token lists for empty chains. */
  async bootstrap(): Promise<void> {
    for (const t of MOCK_TOKENS) {
      this.store.upsertTokenSeed({
        chain: "mock",
        address: t.address,
        symbol: t.symbol,
        name: t.name,
        decimals: t.decimals,
        logoUrl: null,
        source: "simulator",
        verified: t.symbol !== "mRUG",
        tags: ["simulator"],
      });
      this.store.setTokenMarket("mock", t.address, {
        priceUsd: t.priceUsd,
        liquidityUsd: t.symbol === "mRUG" ? 900 : 2_000_000,
        volume24hUsd: 150_000,
        fdvUsd: null,
        marketCapUsd: null,
        priceChange24hPct: 0,
        pairCreatedAt: null,
        topPairUrl: null,
        updatedAt: new Date().toISOString(),
      });
    }
    if (!this.store.getSettings().marketData.tokenLists) return;
    for (const chain of MAINNET_CHAINS) {
      if (this.chains.enabled(chain) && this.store.countTokens(chain) === 0) await this.syncLists(chain).catch(() => undefined);
    }
    await this.refreshStocks(true);
    await this.addPinnedCommodities();
    await this.refreshFunds();
    await this.syncRanks({ now: true });
    this.checkSources();
  }

  /** The lists the catalog is built from: when each was last read whole, what failed since, and when it is asked again. */
  sources(): ProviderStatus[] {
    if (!RANKED_CHAINS.some((c) => this.chains.enabled(c))) return [];
    const configured = this.store.getSettings().marketData.tokenLists;
    const synced = this.stocksSynced();
    const stocksTried = this.store.getKv<string>(STOCKS_TRIED_KEY);
    const short = this.shortReads();
    const stocks = STOCK_SOURCES.filter((s) => this.stockSourceOn(s));
    const list: { id: CatalogSource; good: string | null; ttl: number; retryAt: number | null }[] = [
      { id: "coingecko", good: this.store.getKv<string>(RANKS_SYNCED_KEY), ttl: this.ranksTtlMs, retryAt: this.tries.retryAt("coingecko") },
      ...stocks.map((id) => ({
        id,
        good: synced[id] ?? null,
        ttl: this.ranksTtlMs,
        retryAt: stocksTried ? Math.max(Date.parse(stocksTried) + STOCKS_RETRY_MS, short[id] ? Date.parse(short[id].last) + SHORT_AGAIN_MS : 0) : null,
      })),
      { id: "funds", good: this.funds.readAt(), ttl: FUNDS_TTL_MS, retryAt: Date.parse(this.tries.get("funds").triedAt ?? "") + FUNDS_RETRY_MS },
    ];
    return list.map(({ id, good, ttl, retryAt }) => {
      const t = this.tries.get(id);
      const old = good === null || Date.now() - Date.parse(good) > OLD_AFTER * ttl;
      return {
        id,
        kind: "catalog" as const,
        label: CATALOG_SOURCE_NAME[id],
        configured,
        state: !configured ? ("disabled" as const) : old ? ("degraded" as const) : ("healthy" as const),
        consecutiveFailures: t.failures,
        lastError: t.error,
        lastSuccessAt: good,
        openUntil: t.failures > 0 && retryAt ? new Date(retryAt).toISOString() : null,
      };
    });
  }

  /** bStocks are on BNB Chain only and Backpack's tokens on Solana only: with the chain off, their list is not asked for. */
  private stockSourceOn(source: StockSource): boolean {
    if (source === "bstocks") return this.chains.enabled("bsc") && BSTOCKS_LIST_URL !== null;
    return source !== "backpack" || this.chains.enabled("solana");
  }

  /**
   * Backpack Securities' tokens: CoinGecko's contracts under the issuer's id, each proven by its mint on chain (providers/backpack.ts).
   * A listed contract the chain doesn't confirm is told once.
   */
  private async readBackpack(opts: { onError: (why: string) => void }): Promise<StockSeed[]> {
    const refused: string[] = [];
    let read = true;
    const seeds = await fetchBackpackStocks({
      onError: (why) => {
        read = false;
        opts.onError(why);
      },
      coingecko: this.coingecko,
      readMints: (mints) => this.chains.get("solana").getMintControls!(mints),
      onRefused: (text) => void refused.push(text),
    });
    // A read that failed says nothing about what was refused before.
    if (read && this.tries.tell("backpack:refused", refused.length > 0 ? refused.join() : null))
      this.bus.log(
        "warn",
        "tokens.stocks",
        `${refused.length} contracts CoinGecko lists as Backpack Securities' are not taken: ${refused.slice(0, 10).join("; ")}`,
        {
          refused,
        },
      );
    return seeds;
  }

  /** One warning when a list gets old, however often it fails after that. */
  checkSources(): void {
    for (const s of this.sources()) {
      const old = s.state === "degraded" && s.consecutiveFailures > 0;
      // A list never read yet: its first failure is a normal start, tried again soon.
      const state = !old ? null : (s.lastSuccessAt ?? (s.consecutiveFailures > 1 ? "never" : null));
      if (!this.tries.tell(`old:${s.id}`, state)) continue;
      const text = s.lastSuccessAt
        ? `The list of ${s.label} was not read whole since ${s.lastSuccessAt.slice(0, 16).replace("T", " ")} UTC, the last copy stays in use: ${s.lastError}`
        : `The list of ${s.label} was not read yet: ${s.lastError}`;
      this.bus.log("warn", "tokens.sources", text, { source: s.id });
    }
  }

  async syncLists(chain?: ChainKey): Promise<number> {
    const targets = chain ? [chain] : (["ethereum", "bsc", "solana", "sepolia"] as ChainKey[]).filter((c) => this.chains.enabled(c));
    let added = 0;
    for (const c of targets) {
      const seeds = await fetchTokenList(c);
      this.store.transaction(() => {
        for (const s of seeds) if (this.store.upsertTokenSeed({ ...s, address: normalizeAsset(c, s.address) })) added++;
      });
      this.bus.log("info", "tokens.sync", `Token lists for ${CHAINS[c].name}: ${seeds.length} tokens`, { chain: c, count: seeds.length });
    }
    if (!chain || MAINNET_CHAINS.includes(chain)) added += await this.syncStocks();
    return added;
  }

  /** syncStocks when the last one is older than the ranks may be: halts, new tokens and listings change at the issuers. Never throws. A start tries again at once after a failure. */
  async refreshStocks(atStart = false): Promise<void> {
    if (!this.store.getSettings().marketData.tokenLists) return;
    const age = (at: string | null | undefined) => (at ? Date.now() - Date.parse(at) : Number.POSITIVE_INFINITY);
    const synced = this.stocksSynced();
    // A list that only lacks too many tokens did answer: asked again at once it would say the same, so it waits its day, at a start too.
    const short = this.shortReads();
    const due = STOCK_SOURCES.filter((s) => age(synced[s]) >= this.ranksTtlMs && age(short[s]?.last) >= SHORT_AGAIN_MS);
    if (due.length === 0) return;
    if (!atStart && (age(this.store.getKv<string>(STOCKS_TRIED_KEY)) < STOCKS_RETRY_MS || !RANKED_CHAINS.some((c) => this.chains.enabled(c)))) return;
    this.store.setKv(STOCKS_TRIED_KEY, new Date().toISOString());
    await this.syncStocks(due).catch((err) => {
      this.bus.log("warn", "tokens.stocks", `Tokenized stocks not updated, keeping the previous ones: ${errorMessage(err)}`);
    });
  }

  /** When each issuer's list was last read whole. One time for all of them: written by a version before they were told apart. */
  private stocksSynced(): Partial<Record<StockSource, string>> {
    const at = this.store.getKv<string | Partial<Record<StockSource, string>>>(STOCKS_SYNCED_KEY);
    return typeof at === "string" ? Object.fromEntries(STOCK_SOURCES.map((s) => [s, at])) : (at ?? {});
  }

  private shortReads(): Partial<Record<StockSource, ShortReads>> {
    return this.store.getKv<Partial<Record<StockSource, ShortReads>>>(SHORT_KEY) ?? {};
  }

  /**
   * Whether a list that answered without errors is whole. One that lacks more than a tenth of the issuer's known tokens is not, until
   * SHORT_READS of them agree: then the tokens all of them lacked are taken for retired, missing since the first of these reads.
   */
  private listWhole(source: StockSource, known: readonly Token[], inLists: ReadonlySet<string>, at: string): boolean {
    const { [source]: before, ...others } = this.shortReads();
    const keep = (r: ShortReads | null) => this.store.setKv(SHORT_KEY, r ? { ...others, [source]: r } : others);
    const lacks = known.map((t) => `${t.chain}:${t.address}`).filter((k) => !inLists.has(k));
    const enough = (retired: number) => known.length - lacks.length >= (known.length - retired) * MIN_LISTED;
    if (enough(0)) {
      if (before) keep(null);
      return true;
    }
    if (before && Date.parse(at) - Date.parse(before.last) < SHORT_AGAIN_MS) return false;
    const had = new Set(before?.lacks);
    const same = lacks.filter((k) => had.has(k));
    if (!before || !enough(same.length)) {
      keep({ first: at, last: at, reads: 1, lacks });
      return false;
    }
    if (before.reads + 1 < SHORT_READS) {
      keep({ first: before.first, last: at, reads: before.reads + 1, lacks: same });
      return false;
    }
    keep(null);
    const missed = this.store.getKv<Record<string, string>>(MISSED_KEY) ?? {};
    this.store.setKv(MISSED_KEY, { ...Object.fromEntries(same.map((k) => [k, before.first])), ...missed });
    return true;
  }

  /** Warns of the refused entries not told yet; one a source no longer lists, or that is taken now, is forgotten. */
  private tellRefused(sources: readonly StockSource[], refused: readonly { seed: StockSeed; text: string }[], failed: ReadonlyMap<StockSource, string>): void {
    const told = this.store.getKv<Partial<Record<StockSource, string[]>>>(REFUSED_KEY) ?? {};
    const fresh: string[] = [];
    for (const source of sources) {
      const had = new Set(told[source]);
      const now = refused.filter((r) => r.seed.stock.provider === source).map((r) => ({ key: `${r.seed.chain}:${r.seed.address}`, text: r.text }));
      fresh.push(...now.filter((r) => !had.has(r.key)).map((r) => r.text));
      // A list not read whole says nothing about the entries it lacks.
      told[source] = [...new Set([...(failed.has(source) ? had : []), ...now.map((r) => r.key)])];
    }
    this.store.setKv(REFUSED_KEY, told);
    if (fresh.length > 0)
      this.bus.log("warn", "tokens.stocks", `${fresh.length} entries of the issuers' lists not taken: ${fresh.slice(0, 10).join("; ")}`, { refused: fresh });
  }

  /**
   * Why an entry of an issuer's list is not taken, or null. A list describes its issuer's own tokens; it never turns a token known as
   * something else into one, and a second address under one symbol is what a tampered list would add, so it waits until another source
   * (a curated list, CoinGecko) carries that very address too. So does a new symbol for a share the issuer already has a token of.
   * `addresses`: every address known or listed per issuer, chain and symbol; `shares`: the stored token of each issuer, chain and ISIN.
   */
  private refusal(s: StockSeed, addresses: ReadonlyMap<string, ReadonlySet<string>>, shares: ReadonlyMap<string, string>): string | null {
    if (isLookalike(s.chain, s.address)) return "a known look-alike";
    const known = this.store.getToken(s.chain, s.address);
    if (known?.stock) return known.stock.provider === s.stock.provider ? null : `already ${known.symbol} of ${known.stock.provider}`;
    // A ranked token may be a coin with a price of its own: CoinGecko has to call it this issuer's too.
    const itsOwn = known?.rank == null || COINGECKO_ISSUER[s.stock.provider]?.test(known.coingeckoId ?? "") === true;
    if (known && (!itsOwn || known.symbol.toUpperCase() !== s.symbol.toUpperCase())) return `already known as ${known.symbol}`;
    const vouched = known?.verified === true && known.sources.some((x) => x !== s.source && x !== "onchain");
    if (vouched) return null;
    if (addresses.get(symbolKey(s))!.size > 1) return "a second address for that symbol, with no second source yet";
    const other = shares.get(shareKey(s) ?? "");
    return other ? `a second token for the share of ${other}, with no second source yet` : null;
  }

  /** The metal tokens pinned by address, read from the chain: no list may carry them, and the catalog offers them. */
  private async addPinnedCommodities(): Promise<void> {
    for (const c of COMMODITY_TOKENS)
      if (this.chains.enabled(c.chain) && !this.store.getToken(c.chain, c.address)) await this.ensure(c.chain, c.address).catch(() => undefined);
  }

  /** The fund directory, once a day (tokens/funds.ts). Never throws. */
  async refreshFunds(): Promise<void> {
    if (RANKED_CHAINS.some((c) => this.chains.enabled(c)) && this.store.getSettings().marketData.tokenLists) await this.funds.refresh();
  }

  /** Decimals as the chain says, by `chain:address`. A chain that doesn't answer adds none and is named in `unread`. */
  private async readDecimals(tokens: readonly { chain: ChainKey; address: string }[]): Promise<{ decimals: Map<string, number>; unread: ChainKey[] }> {
    const decimals = new Map<string, number>();
    const unread: ChainKey[] = [];
    for (const chain of new Set(tokens.map((t) => t.chain))) {
      try {
        const read = await this.chains.get(chain).getDecimals!(tokens.filter((t) => t.chain === chain).map((t) => t.address));
        for (const [address, n] of read) decimals.set(`${chain}:${address}`, n);
      } catch {
        unread.push(chain);
      }
    }
    return { decimals, unread };
  }

  /**
   * Tokenized stocks from the issuers' own lists (xStocks API, Ondo token list + verified Jupiter mints, Binance's bStocks list), and
   * Backpack Securities' from CoinGecko's contracts proven on chain (ADR 0027).
   * Decimals are read on chain, never assumed per issuer: the old Backed tokens have 9 on Solana where newer xStocks have 8 (bTSLA,
   * read 2026-12-22). A new token whose decimals can't be read is left out until they can, and its list counts as failed; a stored one
   * is corrected.
   */
  async syncStocks(sources: readonly StockSource[] = STOCK_SOURCES): Promise<number> {
    const started = new Date().toISOString();
    const failed = new Map<StockSource, string>();
    const fail = (source: StockSource, why: string) => void failed.set(source, failed.get(source) ?? why);
    const read = async (source: StockSource, fetch: (o: { onError: (why: string) => void }) => Promise<StockSeed[]>): Promise<StockSeed[]> => {
      if (!sources.includes(source)) return [];
      const seeds = await fetch({ onError: (why) => fail(source, why) }).catch(() => []);
      if (seeds.length === 0) fail(source, "the list came empty");
      return seeds;
    };
    const [x, ondo, b, bp] = await Promise.all([
      read("xstocks", fetchXStocks),
      read("ondo", fetchOndoStocks),
      this.stockSourceOn("bstocks") ? read("bstocks", fetchBStocks) : [],
      this.stockSourceOn("backpack") ? read("backpack", (o) => this.readBackpack(o)) : [],
    ]);
    let added = 0;
    const listed = [...x, ...ondo, ...b, ...bp].filter((s) => this.chains.enabled(s.chain)).map((s) => ({ ...s, address: normalizeAsset(s.chain, s.address) }));
    const addresses = new Map<string, Set<string>>();
    const note = (key: string, address: string) => addresses.set(key, (addresses.get(key) ?? new Set()).add(address));
    const shares = new Map<string, string>();
    for (const t of this.store.stockTokens()) {
      const stored = { ...t, stock: t.stock! };
      note(symbolKey(stored), t.address);
      const share = shareKey(stored);
      if (share) shares.set(share, t.symbol);
    }
    for (const s of listed) note(symbolKey(s), s.address);
    const refused: { seed: StockSeed; text: string }[] = [];
    const seeds = listed.filter((s) => {
      const why = this.refusal(s, addresses, shares);
      if (why) refused.push({ seed: s, text: `${s.symbol} at ${s.address} on ${CHAINS[s.chain].name} (${why})` });
      return why === null;
    });
    const newlyClosed = new Set(
      seeds.filter((s) => s.stock.haltDoubt === "redeem_only" && !this.store.getToken(s.chain, s.address)?.stock?.halted).map((s) => s.symbol),
    );
    const believed = newlyClosed.size <= MAX_NEWLY_CLOSED;
    if (this.tries.tell("closed", believed ? null : [...newlyClosed].sort().join()))
      this.bus.log("warn", "tokens.stocks", `xStocks' list says ${newlyClosed.size} tokens more are only taken back: not believed, they stay as they were`);
    const { decimals: onChain, unread } = await this.readDecimals(seeds);
    this.store.transaction(() => {
      for (const s of seeds) {
        const { address } = s;
        const read = onChain.get(`${s.chain}:${address}`);
        const known = this.store.getToken(s.chain, address);
        const decimals = read ?? s.decimals ?? known?.decimals;
        if (decimals === undefined) {
          fail(s.stock.provider as StockSource, `the decimals of ${s.symbol} on ${CHAINS[s.chain].name} could not be read`);
          continue;
        }
        if (s.stock.shareUnread && !known?.stock) continue;
        if (known && read !== undefined && known.decimals !== read) {
          this.store.setTokenDecimals(s.chain, address, read);
          this.bus.log(
            "warn",
            "tokens.stocks",
            `${s.symbol} on ${CHAINS[s.chain].name}: decimals corrected from ${known.decimals} to ${read}, as the chain says`,
          );
        }
        // Its own issuer renamed it (same address): the share price and multiplier are asked by this symbol. A symbol another token has stays its.
        const own = known?.stock?.provider === s.stock.provider && s.source === s.stock.provider;
        if (known && own && (known.symbol !== s.symbol || known.name !== s.name) && addresses.get(symbolKey(s))!.size === 1) {
          this.store.renameToken(s.chain, address, s.symbol, s.name);
          if (known.symbol !== s.symbol)
            this.bus.log("info", "tokens.stocks", `${known.symbol} on ${CHAINS[s.chain].name} is called ${s.symbol} by its issuer now`, { address });
        }
        if (this.store.upsertTokenSeed({ ...s, address, decimals, tags: [...new Set([...s.tags, "stock", s.stock.provider])] })) added++;
        const prev = this.store.getToken(s.chain, address)?.stock;
        const keep = s.stock.shareUnread === true;
        const listing = (keep ? null : s.stock.listing) ?? prev?.listing;
        this.store.setTokenStock(s.chain, address, {
          provider: s.stock.provider,
          ticker: prev && (keep || (!s.stock.listing && prev.listing)) ? prev.ticker : s.stock.ticker,
          isin: s.stock.isin ?? prev?.isin ?? null,
          ...(prev?.fund !== undefined ? { fund: prev.fund } : {}),
          underlyingIsin: (keep ? prev?.underlyingIsin : s.stock.underlyingIsin) ?? null,
          // A listing not read this time keeps the one known: a failed page must not make a foreign share look like an unread one.
          ...(listing ? { listing } : {}),
          halted: s.stock.haltDoubt === "unread" || (s.stock.haltDoubt && !believed) ? (prev?.halted ?? false) : s.stock.halted,
          multiplier: s.stock.multiplier ?? prev?.multiplier ?? null,
          referencePriceUsd: prev?.referencePriceUsd ?? null,
          referenceAt: prev?.referenceAt ?? null,
        });
      }
    });
    this.funds.classify();
    const stored = this.store.stockTokens().filter((t) => this.chains.enabled(t.chain) && !t.stock!.unlistedSince);
    const inLists = new Set(listed.map((s) => `${s.chain}:${s.address}`));
    for (const chain of unread) for (const s of sources) fail(s, `decimals on ${CHAINS[chain].name} could not be read`);
    for (const source of sources) {
      if (failed.has(source)) continue;
      const known = stored.filter((t) => t.stock!.provider === source);
      const still = known.filter((t) => inLists.has(`${t.chain}:${t.address}`)).length;
      if (!this.listWhole(source, known, inLists, started)) fail(source, `the list has only ${still} of ${known.length} known tokens`);
    }
    this.tellRefused(sources, refused, failed);
    const whole = sources.filter((s) => !failed.has(s));
    for (const s of sources) {
      const why = failed.get(s);
      if (why === undefined) this.tries.good(s);
      else this.tries.failed(s, why);
    }
    this.noteUnlisted(
      whole,
      inLists,
      refused.map((r) => r.seed),
    );
    const at = new Date().toISOString();
    if (whole.length > 0) this.store.setKv(STOCKS_SYNCED_KEY, { ...this.stocksSynced(), ...Object.fromEntries(whole.map((s) => [s, at])) });
    this.bus.log(
      "info",
      "tokens.stocks",
      `Tokenized stocks synced: ${x.length} xStocks, ${ondo.length} Ondo deployments, ${b.length} bStocks, ${bp.length} Backpack`,
      {
        added,
      },
    );
    return added;
  }

  /**
   * Marks the tokens two whole reads of their issuer's list lacked, and says so once. Nothing about buying changes: whether that is a
   * reason to stop is the owner's to say. Back on the list, syncStocks writes the token without the mark.
   */
  private noteUnlisted(whole: readonly StockSource[], inLists: ReadonlySet<string>, refused: readonly StockSeed[]): void {
    const missed = this.store.getKv<Record<string, string>>(MISSED_KEY) ?? {};
    const now = new Date().toISOString();
    const gone: string[] = [];
    for (const t of this.store.stockTokens()) {
      const stock = t.stock!;
      const key = `${t.chain}:${t.address}`;
      if (!whole.includes(stock.provider as StockSource) || !this.chains.enabled(t.chain)) continue;
      if (inLists.has(key)) {
        delete missed[key];
        continue;
      }
      const since = missed[key] ?? now;
      missed[key] = since;
      if (Date.now() - Date.parse(since) < MISSED_AGAIN_MS) continue;
      const share = shareKey({ ...t, stock });
      const movedTo = refused.find(
        (s) => s.chain === t.chain && s.stock.provider === stock.provider && (s.symbol === t.symbol || (share !== null && shareKey(s) === share)),
      )?.address;
      if (stock.unlistedSince && stock.movedTo === movedTo) continue;
      const { movedTo: _, ...rest } = stock;
      this.store.setTokenStock(t.chain, t.address, { ...rest, unlistedSince: since, ...(movedTo ? { movedTo } : {}) });
      const where = `${t.symbol} on ${CHAINS[t.chain].name}`;
      gone.push(movedTo ? `${where}: the list has ${movedTo} now` : where);
    }
    this.store.setKv(MISSED_KEY, missed);
    if (gone.length > 0)
      this.bus.log("warn", "tokens.stocks", `Not on the issuer's list any more, still bought where a basket has it: ${gone.slice(0, 10).join("; ")}`, { gone });
  }

  /**
   * CoinGecko top-1000 market-cap ranks, attached to each coin's canonical contract only (a look-alike
   * with the same symbol stays unranked). Ranked contracts missing from the catalog are added from
   * on-chain metadata first. Skips when the last successful run is under a day old unless `force`, and while a failed one is
   * left alone (sourceRetryMs), which a restart and the owner's Sync (`now`) cut to a minute.
   * Never throws: on failure it logs a warning and the previous ranks stay. Returns tokens ranked.
   */
  syncRanks(opts: { force?: boolean; now?: boolean } = {}): Promise<number> {
    this.ranksSync ??= this.runRanksSync(opts.force === true, opts.now === true).finally(() => (this.ranksSync = null));
    return this.ranksSync;
  }

  private async runRanksSync(force: boolean, now: boolean): Promise<number> {
    const chains = RANKED_CHAINS.filter((c) => this.chains.enabled(c));
    if (chains.length === 0 || !this.store.getSettings().marketData.tokenLists) return 0;
    const last = this.store.getKv<string>(RANKS_SYNCED_KEY);
    if (!force && last && Date.now() - Date.parse(last) < this.ranksTtlMs) return 0;
    // A ranking already downloaded (a run stopped before it was applied) costs CoinGecko nothing.
    const wait = now && this.cachedRanking() ? 0 : (this.tries.retryAt("coingecko", now) ?? 0);
    if (!force && Date.now() < wait) return 0;

    const errors: string[] = [];
    try {
      // Figures come only with a fresh download: a resumed run's cached ranking has none, and the sweep fills them in.
      let quotes: ReadonlyMap<string, MarketQuote> = new Map();
      const top =
        (force ? null : this.cachedRanking()) ??
        (await this.downloadRanking(errors).then((d) => {
          if (d) quotes = d.quotes;
          return d?.rows ?? null;
        }));
      if (!top) {
        const again = this.tries.get("coingecko").failures > 0;
        this.tries.failed("coingecko", errors.join("; ") || "no data");
        this.bus.log(again ? "info" : "warn", "tokens.ranks", `Market-cap ranks not updated, keeping the previous ones: ${errors.join("; ") || "no data"}`);
        return 0;
      }
      const wanted = top.filter((r) => r.address !== NATIVE && chains.includes(r.chain));
      // A contract of an issuer the owner picks is the stock sync's to add, once the mint proves itself (ADR 0027).
      const added = await this.addMissingRanked(wanted.filter((r) => !OWNER_PICKED_COINGECKO_ID.test(r.coingeckoId)));
      const ranked = this.store.setTokenRanks(wanted);
      if (quotes.size > 0) {
        this.store.setAssetQuotes(quotes);
        this.store.setKv(QUOTES_SWEPT_KEY, new Date().toISOString());
      }
      this.store.setKv(RANKS_SYNCED_KEY, new Date().toISOString());
      this.store.setKv(RANKS_CACHE_KEY, null);
      this.tries.good("coingecko");
      this.bus.log("info", "tokens.ranks", `Market-cap ranks: ${ranked} tokens ranked, ${added} added from on-chain data`, { ranked, added });
      return ranked;
    } catch (err) {
      const again = this.tries.get("coingecko").failures > 0;
      this.tries.failed("coingecko", errorMessage(err));
      this.bus.log(again ? "info" : "warn", "tokens.ranks", `Market-cap ranks failed, keeping the previous ones: ${errorMessage(err)}`);
      return 0;
    }
  }

  private async downloadRanking(errors: string[]): Promise<{ rows: RankedRow[]; quotes: ReadonlyMap<string, MarketQuote> } | null> {
    const top = await fetchCoinGeckoTop({ ...this.coingecko, onError: (m) => errors.push(m) });
    if (!top) return null;
    // A ranking replaces the last one whole, so one that lost contracts on a chain would take the identity (rank, id) of good coins.
    for (const chain of RANKED_CHAINS.filter((c) => this.chains.enabled(c))) {
      const listed = top.assets.filter((a) => a.chain === chain && a.address !== NATIVE).length;
      const ranked = this.store.countRanked(chain);
      if (listed >= ranked * MIN_RANKS_KEPT) continue;
      errors.push(`coingecko-list: only ${listed} contracts on ${CHAINS[chain].name}, ${ranked} are ranked now`);
      return null;
    }
    const rows = top.assets.map(({ chain, address, rank, coingeckoId, logoUrl }): RankedRow => ({ chain, address, rank, coingeckoId, logoUrl }));
    this.store.setKv(RANKS_CACHE_KEY, { at: new Date().toISOString(), ranked: rows });
    return { rows, quotes: top.quotes };
  }

  /** The ranking of an earlier run that did not finish (stopped while adding tokens), if it is still fresh. */
  private cachedRanking(): RankedRow[] | null {
    const cached = this.store.getKv<{ at: string; ranked: RankedRow[] }>(RANKS_CACHE_KEY);
    return cached && Date.now() - Date.parse(cached.at) < this.ranksTtlMs ? cached.ranked : null;
  }

  /** Reads metadata on-chain for ranked contracts the lists lack; contracts that are not real tokens are skipped. */
  private async addMissingRanked(ranked: readonly Pick<RankedAsset, "chain" | "address">[]): Promise<number> {
    let added = 0;
    for (const chain of RANKED_CHAINS) {
      const have = this.store.tokenAddresses(chain);
      const missing = ranked.filter((r) => r.chain === chain && !have.has(r.address));
      // Solana lookups share Jupiter's request budget with trading, so they go one at a time.
      for (const batch of chunk(missing, chain === "solana" ? 1 : 4)) {
        const results = await Promise.all(
          batch.map((r) =>
            this.ensure(chain, r.address).then(
              () => true,
              () => false,
            ),
          ),
        );
        added += results.filter(Boolean).length;
      }
    }
    return added;
  }

  /**
   * Underlying share price (USD) and how many shares one whole token represents. EVM xStocks fold
   * the corporate-action multiplier into balanceOf, so 1 token = 1 share there; Solana Token-2022
   * mints keep raw balances, so shares = raw × multiplier. Ondo and bStocks take the share price
   * xStocks quotes for the same ticker.
   *
   * Ondo and bStocks keep raw balances too (ADR 0010), and so do Backpack's tokens (ADR 0027). Ondo and Backpack on Solana: the
   * mint's own multiplier, read with every check; unreadable, one share or the last known part of one. Ondo on EVM has no source
   * here and counts as 1. bStocks: Binance's list, read with every new reference price; when the list
   * can't say, there is no reference. A ratio above MAX_SHARES_PER_TOKEN counts as 1.
   */
  async stockReference(
    chain: ChainKey,
    address: string,
    opts: { allowLastClose?: boolean; policy?: PricingPolicy; maxSpreadPct?: number } = {},
  ): Promise<StockReference | null> {
    const key = `${chain}:${address}`;
    const token = this.store.getToken(chain, address);
    const stock = token?.stock;
    if (!token || !stock) return null;
    const check = await this.references.check(token, opts);
    if (!check.ok) {
      this.referenceFailures.set(key, {
        code: check.code,
        reason: check.reason,
        check: check.check,
        ...(check.untilMs !== undefined ? { untilMs: check.untilMs } : {}),
      });
      return null;
    }
    this.referenceFailures.delete(key);
    // The corporate-action multiplier is read again at most every REFERENCE_TTL_MS; a failed read keeps the one known (never null for it).
    let multiplier = this.store.getToken(chain, address)?.stock?.multiplier ?? stock.multiplier;
    const multiplierAt = this.store.getKv<number>(`refmult:${key}`) ?? 0;
    if (Date.now() - multiplierAt >= REFERENCE_TTL_MS && (stock.provider === "bstocks" || (chain === "solana" && stock.provider === "xstocks"))) {
      if (stock.provider === "xstocks") {
        const m = await fetchXStockMultiplier(token.symbol, "solana");
        multiplier = m?.current ?? multiplier;
        // An announced change (split, dividend reinvestment) and when it applies: around that moment the share count is unsure.
        this.store.setKv(`refaction:${key}`, m?.next && m.activation ? { next: m.next, at: toEpochMs(m.activation), reason: m.reason } : null);
      } else if (stock.provider === "bstocks")
        multiplier = (await fetchBStocks({ timeoutMs: 10_000 })).find((b) => b.address === address)?.stock.multiplier ?? null;
      const current = this.store.getToken(chain, address)?.stock ?? stock;
      this.store.setTokenStock(chain, address, { ...current, multiplier });
      this.store.setKv(`refmult:${key}`, Date.now());
    }
    if (mintSaysShares(chain, stock.provider)) {
      const read = await this.uiMultiplier(chain, address);
      // Not readable now: one share, as without a multiplier, or the part of a share known before, whichever is less.
      const next = read?.current ?? (multiplier !== null && multiplier < 1 ? multiplier : null);
      if (next !== multiplier) {
        multiplier = next;
        this.store.setTokenStock(chain, address, { ...(this.store.getToken(chain, address)?.stock ?? stock), multiplier });
      }
      if (read) this.noteMintRatio(key, read);
    } else if (stock.provider !== "xstocks" && multiplier !== null) this.noteRatio(key, multiplier, Date.now());
    // Around a multiplier change the token is worth an unsure number of shares: the premium can't be checked, so the buy waits until
    // the change has applied (after a split a day, because the share's price source may lag it).
    for (const action of [this.store.getKv<RatioChange>(`refaction:${key}`), this.store.getKv<RatioChange>(`refnext:${key}`)]) {
      if (!action) continue;
      const waitAfterMs = action.split ? SPLIT_WINDOW_MS : CORPORATE_ACTION_WINDOW_MS;
      // A last close from before a change that applied is a price of the old share.
      const oldClose = action.at <= Date.now() && check.quote.source.startsWith("last_close:") && check.quote.fetchedAt < action.at;
      if (!oldClose && (Date.now() < action.at - CORPORATE_ACTION_WINDOW_MS || Date.now() > action.at + waitAfterMs)) continue;
      this.referenceFailures.set(key, {
        code: "corporate_action",
        check: "corporate_action",
        reason: `a corporate action changes the shares per token to ${action.next} at ${new Date(action.at).toISOString()}${action.reason ? ` (${action.reason})` : ""}; buys wait until it applied`,
        ...(oldClose ? {} : { untilMs: action.at + waitAfterMs }),
      });
      return null;
    }
    const believed = multiplier !== null && multiplier > MAX_SHARES_PER_TOKEN && stock.provider !== "xstocks" ? 1 : multiplier;
    const unitsPerToken = stock.provider === "bstocks" ? believed : chain === "solana" ? (believed ?? 1) : 1;
    if (unitsPerToken === null) {
      this.referenceFailures.set(key, {
        code: "no_reference_price",
        check: "reference_price",
        reason: "how many shares one token is can't be told (no multiplier)",
      });
      return null;
    }
    return { priceUsd: check.quote.priceUsd, unitsPerToken, quote: check.quote, others: check.others };
  }

  /**
   * Whether the issuer halts the token now. Where the mint itself carries the halt (Backpack's pause switch) it is read with every
   * check, so a pause holds a buy back within the same run and not at the next daily sync; a read that fails leaves what is known.
   */
  async issuerHalt(token: Pick<Token, "chain" | "address" | "symbol" | "stock">): Promise<boolean> {
    const stock = token.stock;
    if (!stock) return false;
    if (!mintSaysHalt(token.chain, stock.provider)) return stock.halted;
    let mint: MintControls | undefined;
    try {
      mint = (await this.chains.get(token.chain).getMintControls?.([token.address]))?.get(token.address);
    } catch {
      return stock.halted;
    }
    if (!mint) return stock.halted;
    const current = this.store.getToken(token.chain, token.address)?.stock;
    if (current && current.halted !== mint.paused) {
      this.store.setTokenStock(token.chain, token.address, { ...current, halted: mint.paused });
      const chain = CHAINS[token.chain].name;
      if (mint.paused) this.bus.log("warn", "tokens.stocks", `${token.symbol} on ${chain}: its issuer paused transfers, buys wait`, { address: token.address });
      else this.bus.log("info", "tokens.stocks", `${token.symbol} on ${chain}: its issuer resumed transfers`, { address: token.address });
    }
    return mint.paused;
  }

  private async uiMultiplier(chain: ChainKey, address: string): Promise<UiMultiplier | null> {
    try {
      return (await this.chains.get(chain).getUiMultiplier?.(address)) ?? null;
    } catch {
      return null;
    }
  }

  /** The ratio in use differs from the one used last (or, with `first`, from one share): it changed at `at`, and buys wait from then. */
  private noteRatio(key: string, ratio: number, at: number, first: number | null = null): void {
    const known = this.store.getKv<number>(`refratio:${key}`);
    if (known === ratio) return;
    const from = known ?? first;
    if (from !== null) this.store.setKv(`refaction:${key}`, { next: ratio, at, reason: null, split: isSplit(from, ratio) } satisfies RatioChange);
    this.store.setKv(`refratio:${key}`, ratio);
  }

  /**
   * What the mint itself says: the change to come, apart from the wait after one that applied and gone when it is cancelled; and the
   * ratio now, dated by the mint. A date before the last reading can't be that of a change since: then it counts from now.
   */
  private noteMintRatio(key: string, read: UiMultiplier): void {
    const now = Date.now();
    const toCome: RatioChange | null =
      read.next === read.current ? null : { next: read.next, at: read.at, reason: null, split: isSplit(read.current, read.next) };
    this.store.setKv(`refnext:${key}`, toCome);
    const dated = toCome === null && read.at <= now && read.at >= (this.store.getKv<number>(`refmult:${key}`) ?? 0);
    this.noteRatio(key, read.current, dated ? read.at : now, dated ? 1 : null);
    this.store.setKv(`refmult:${key}`, now);
  }

  /** Why the last stockReference of this token found none (session closed, sources disagree, …), or null. */
  referenceFailure(chain: ChainKey, address: string): ReferenceFailure | null {
    return this.referenceFailures.get(`${chain}:${address}`) ?? null;
  }

  /** Returns the cached token, reading metadata on-chain on first use. */
  async ensure(chain: ChainKey, address: string): Promise<Token> {
    const addr = normalizeAsset(chain, address);
    const existing = this.store.getToken(chain, addr);
    if (existing) return existing;
    this.store.upsertTokenSeed(await this.readSeed(chain, addr));
    return this.store.getToken(chain, addr)!;
  }

  /** The token as `ensure` would return it, stored nowhere: for a check that must not change anything. */
  async look(chain: ChainKey, address: string): Promise<Token> {
    const addr = normalizeAsset(chain, address);
    const existing = this.store.getToken(chain, addr);
    if (existing) return existing;
    const { source, ...seed } = await this.readSeed(chain, addr);
    return {
      ...seed,
      name: readableTokenName(seed.symbol, seed.name),
      sources: [source],
      assetClass: "crypto",
      stock: null,
      favorite: false,
      market: null,
      risk: null,
      rank: null,
      coingeckoId: null,
      quote: null,
      marketCheckedAt: null,
      updatedAt: new Date().toISOString(),
    };
  }

  /** What the chain itself says about a token the catalog doesn't know. */
  private async readSeed(chain: ChainKey, address: string) {
    const driver = this.chains.get(chain);
    if (!driver.isValidAddress(address)) throw new Error(`Invalid token address for ${CHAINS[chain].name}`);
    const { symbol, name, decimals } = await driver.getTokenMeta(address);
    return { chain, address, symbol, name, decimals, logoUrl: null, source: "onchain", verified: false, tags: [] };
  }

  async decimals(chain: ChainKey, asset: string): Promise<number> {
    if (asset === NATIVE) return CHAINS[chain].nativeDecimals;
    return (await this.ensure(chain, asset)).decimals;
  }
  async symbol(chain: ChainKey, asset: string): Promise<string> {
    if (asset === NATIVE) return CHAINS[chain].nativeSymbol;
    return (await this.ensure(chain, asset).catch(() => null))?.symbol ?? `${asset.slice(0, 6)}…`;
  }

  /** USD price from cached market data, refreshed from DexScreener when stale. */
  async marketPrice(chain: ChainKey, address: string, maxAgeMs = MARKET_STALE_MS): Promise<number | null> {
    const t = this.store.getToken(chain, address);
    const fresh = t?.market && Date.now() - Date.parse(t.market.updatedAt) < maxAgeMs;
    if (fresh) return t.market!.priceUsd;
    // A price on the buying path: no pool lists (one more request per token); the stored pool sums stay as they were.
    await this.refreshPrice(chain, normalizeAsset(chain, address));
    // Read again: another refresh may have stored a newer price while this one waited, and marketReadAt() tells that one's age.
    return this.store.getToken(chain, address)?.market?.priceUsd ?? null;
  }

  /** One request per token at a time: a page over many strategies asks for the same few tokens, in the queue a buy's price waits in too. */
  private refreshPrice(chain: ChainKey, address: string): Promise<unknown> {
    const key = `${chain}:${address}`;
    const running = this.priceReads.get(key);
    if (running) return running;
    const read = this.refreshMarket(chain, [address], { pools: false })
      .catch(() => undefined)
      .finally(() => this.priceReads.delete(key));
    this.priceReads.set(key, read);
    return read;
  }

  /**
   * What one token is worth by what is stored: its believed DEX price, else what independent sources say (a share's price times the shares
   * per token, the asset's price, quotes it could be bought and sold at), else the last believed price. `old`: it could not be renewed for a
   * day (a share's: for a day of trading). To show and to value holdings; limits and buys take `marketPrice` alone.
   */
  storedPrice(chain: ChainKey, address: string): { usd: number; old: boolean; basis: PriceBasis } | null {
    const t = this.store.getToken(chain, address);
    if (!t) return null;
    const now = Date.now();
    const isOld = (at: number, until = now) => !(until - at < STORED_PRICE_MAX_AGE_MS);
    const market = t.market?.priceUsd != null ? { usd: t.market.priceUsd, at: Date.parse(t.market.updatedAt) } : null;
    if (market && !isOld(market.at)) return { usd: market.usd, old: false, basis: "market" };
    const witnesses = this.witnesses(t);
    const outside = independentPrice(t, witnesses, now);
    const outsideOld = outside && isOld(outside.at) && (outside.source !== "share" || isOld(outside.at, lastPriced(now)));
    if (outside && !outsideOld) return { usd: outside.usd, old: false, basis: outside.source };
    const last = market?.usd ?? t.market?.priceCheck?.lastGood?.priceUsd;
    if (last !== undefined) return { usd: last, old: true, basis: "last" };
    const any = outside ?? independentPrice(t, witnesses, now, { anyAge: true });
    return any && { usd: any.usd, old: true, basis: any.source };
  }

  /** The prices a token has besides its market figures: what a holding of it counts as, and what it was last quoted at both ways. */
  pricing(token: Token): TokenPricing {
    const value = token.chain === "mock" ? null : this.storedPrice(token.chain, token.address);
    const quotes = executablePrices(this.store.getKv<Tradability>(`tradability:${token.chain}:${token.address}`), token.decimals);
    return {
      valueUsd: value?.usd ?? token.market?.priceUsd ?? null,
      basis: value ? (value.old ? "last" : value.basis) : token.market?.priceUsd != null ? "market" : null,
      buyUsd: quotes?.buyUsd ?? null,
      sellUsd: quotes?.sellUsd ?? null,
      sizeUsd: quotes?.sizeUsd ?? null,
      quotedAt: quotes ? new Date(quotes.at).toISOString() : null,
    };
  }

  /** Whether the token's DEX price is believed, and why not; null while it was not looked at. */
  priceStatus(chain: ChainKey, address: string): PriceStatus | null {
    return this.store.getToken(chain, address)?.market?.priceCheck?.status ?? null;
  }

  /** The last DEX price that was believed, however old. */
  lastBelievedPrice(chain: ChainKey, address: string): number | null {
    const m = this.store.getToken(chain, address)?.market;
    return m?.priceUsd ?? m?.priceCheck?.lastGood?.priceUsd ?? null;
  }

  /** What sources other than the token's DexScreener pairs say it is worth. */
  private witnesses(t: Token): Witness[] {
    const answer = this.priceWitnesses.get(t.chain, t.address);
    return witnessesOf(t, {
      llama: answer?.priceUsd != null ? { priceUsd: answer.priceUsd, at: answer.at } : null,
      tradability: this.store.getKv<Tradability>(`tradability:${t.chain}:${t.address}`),
    });
  }

  /**
   * Every source's newest price of one coin, for judging a peg (ADR 0028): the believed pools' price (read again when older than
   * `maxAgeMs`), DefiLlama's asked now (kept for a minute; its time is DefiLlama's own measurement), and what is stored of the
   * other sources. A source that doesn't answer is absent; the caller decides what that means. Never throws.
   */
  async pegReadings(chain: ChainKey, address: string, maxAgeMs: number): Promise<PegReading[]> {
    const out: PegReading[] = [];
    const pools = await this.marketPrice(chain, address, maxAgeMs).catch(() => null);
    const poolsAt = this.marketReadAt(chain, address);
    if (pools !== null && poolsAt !== null) out.push({ source: "pools", usd: pools, readAt: poolsAt });
    if (Date.now() - (this.priceWitnesses.get(chain, address)?.askedAt ?? 0) >= PEG_ASK_MS && this.llama.canTry()) {
      const refs = [{ chain, address }];
      const prices = await fetchLlamaPrices(refs, { timeoutMs: WITNESS_TIMEOUT_MS, onError: (m) => this.llama.failure(m) }).catch(() => null);
      if (prices) {
        this.llama.success();
        this.priceWitnesses.save(refs, prices);
      }
    }
    const t = this.store.getToken(chain, address);
    for (const w of t ? this.witnesses(t) : []) out.push({ source: w.source, usd: w.priceUsd, readAt: w.at });
    return out;
  }

  /** DefiLlama's prices of tokens nothing better confirms, and the share counts without which a stock's price can't be judged. Never throws. */
  private async askWitnesses(chain: ChainKey, tokens: readonly { address: string; verdict: PriceVerdict }[]): Promise<void> {
    const now = Date.now();
    const due = tokens.filter(({ address, verdict }) => {
      if (verdict.by.includes("share") || verdict.by.includes("coingecko")) return false;
      const wait = verdict.priceUsd === null ? WITNESS_DUE_MS.doubted : WITNESS_DUE_MS.believed;
      return now - (this.priceWitnesses.get(chain, address)?.askedAt ?? 0) >= wait;
    });
    const doubted = tokens.filter((t) => t.verdict.priceUsd === null).map((t) => t.address);
    await Promise.all([
      this.readShares(chain, doubted),
      ...chunk(due, LLAMA_BATCH).map(async (batch) => {
        if (!this.llama.canTry()) return;
        const refs = batch.map(({ address }) => ({ chain, address }));
        const prices = await fetchLlamaPrices(refs, { timeoutMs: WITNESS_TIMEOUT_MS, onError: (m) => this.llama.failure(m) });
        if (!prices) return;
        this.llama.success();
        this.priceWitnesses.save(refs, prices);
      }),
    ]);
  }

  /** How many shares one token is, read again for stock tokens whose price can't be told without it or contradicts it (a split). */
  private async readShares(chain: ChainKey, addresses: readonly string[]): Promise<void> {
    const now = Date.now();
    const due = addresses.flatMap((address) => {
      const t = this.store.getToken(chain, address);
      const provider = t?.stock?.provider;
      if (!t || !provider || now - (this.sharesReadAt.get(`${chain}:${address}`) ?? 0) < SHARES_DUE_MS) return [];
      return provider === "bstocks" || (chain === "solana" && provider === "xstocks") || mintSaysShares(chain, provider) ? [t] : [];
    });
    // One list has every bStock's count: read once for all of them.
    const bstocks = due.filter((t) => t.stock!.provider === "bstocks");
    if (bstocks.length > 0) {
      const listed = new Map((await fetchBStocks({ timeoutMs: 10_000 }).catch(() => [])).map((b) => [b.address, b.stock.multiplier]));
      for (const t of bstocks) {
        this.sharesReadAt.set(`${chain}:${t.address}`, now);
        this.noteShares(t, listed.get(t.address));
      }
    }
    for (const t of due.filter((d) => d.stock!.provider !== "bstocks").slice(0, SHARES_PER_REFRESH)) {
      this.sharesReadAt.set(`${chain}:${t.address}`, now);
      try {
        const read =
          t.stock!.provider === "xstocks" ? (await fetchXStockMultiplier(t.symbol, "solana"))?.current : (await this.uiMultiplier(chain, t.address))?.current;
        this.noteShares(t, read);
      } catch {
        // The count known so far stays.
      }
    }
  }

  /** When the token's stored market price was read (ms), or null. */
  marketReadAt(chain: ChainKey, address: string): number | null {
    const at = Date.parse(this.store.getToken(chain, address)?.market?.updatedAt ?? "");
    return Number.isNaN(at) ? null : at;
  }

  /**
   * The one place a DEX price is stored, and only one that passed (shared price-trust.ts): a price that is not believed is stored as none,
   * with the reason, what the pools said and the last believed one.
   *
   * `pools`: also sum each token's stablecoin and major pools (poolsUsd, poolCount); default on. Left off, the stored sums are kept.
   * `background`: the market data service's own refresh, outside the pace buys share; `lists`: how many pool lists it may still read.
   * A pair that came without any price leaves the stored figures, and their time, as they were.
   */
  async refreshMarket(
    chain: ChainKey,
    addresses: string[],
    opts: { pools?: boolean; background?: boolean; lists?: { left: number }; onError?: (message: string) => void } = {},
  ): Promise<Map<string, TokenMarket>> {
    if (chain === "mock" || CHAINS[chain].testnet || !this.store.getSettings().marketData.dexscreener) return new Map();
    let failed = false;
    const undecided = new Set<string>();
    const asked = addresses.map((a) => normalizeAsset(chain, a));
    const result = await fetchMarketData(chain, addresses, {
      pools: opts.background ? false : (opts.pools ?? true),
      ...(opts.background && { ownPace: true }),
      ...(opts.lists && { lists: opts.lists }),
      witnesses: (address) => {
        const t = this.store.getToken(chain, address);
        return { share: t?.assetClass === "stock", witnesses: t ? this.witnesses(t) : [] };
      },
      ask: (tokens) => this.askWitnesses(chain, tokens),
      onUndecided: (address) => undecided.add(address),
      onError: (message) => {
        failed = true;
        opts.onError?.(message);
      },
    });
    for (const address of result.keys()) await this.ensure(chain, address).catch(() => undefined);
    this.store.transaction(() => {
      // Asked and answered: a token DexScreener has no pair for is "no source" now, not "not asked yet". A failed request (429, a
      // timeout) proves nothing, so it marks nothing; nor is a token done whose pools are still to be read.
      if (!failed)
        this.store.markMarketChecked(
          chain,
          asked.filter((a) => !undecided.has(a)),
        );
      for (const [address, market] of result) {
        const before = this.store.getToken(chain, address)?.market;
        const { priceCheck } = market;
        if (opts.background && market.priceUsd === null && priceCheck?.seenUsd == null && before) {
          result.set(address, before);
          continue;
        }
        const lastGood = before?.priceUsd != null && before.priceCheck ? { priceUsd: before.priceUsd, at: before.updatedAt } : before?.priceCheck?.lastGood;
        const merged: TokenMarket = {
          ...market,
          ...(priceCheck && market.priceUsd === null && lastGood && { priceCheck: { ...priceCheck, lastGood } }),
          // A pool list that couldn't be read this time must not erase the last sum.
          ...(market.poolsUsd === undefined &&
            before?.poolsUsd !== undefined && {
              poolsUsd: before.poolsUsd,
              poolCount: before.poolCount ?? null,
              ...(before.poolsAt && { poolsAt: before.poolsAt }),
            }),
        };
        this.store.setTokenMarket(chain, address, merged);
        result.set(address, merged);
      }
    });
    // A stock without a pair has only its share's price, and that needs the count; or DefiLlama's price of the token itself.
    const bare = failed ? [] : asked.filter((a) => !result.has(a) && !undecided.has(a) && this.sharesUnknown(chain, a));
    if (bare.length > 0)
      await this.askWitnesses(
        chain,
        bare.map((address) => ({ address, verdict: NO_PRICE })),
      );
    return result;
  }

  private noteShares(t: Token, read: number | null | undefined): void {
    const stock = this.store.getToken(t.chain, t.address)?.stock;
    if (read != null && stock && read !== stock.multiplier) this.store.setTokenStock(t.chain, t.address, { ...stock, multiplier: read });
  }

  private sharesUnknown(chain: ChainKey, address: string): boolean {
    const t = this.store.getToken(chain, address);
    return Boolean(t?.stock) && knownSharesPerToken(t!) === null;
  }

  /** Full refresh: metadata, market data and safety analysis. */
  async analyze(chain: ChainKey, address: string): Promise<Token> {
    const token = await this.ensure(chain, address);
    await this.refreshMarket(chain, [token.address]).catch((err) =>
      this.bus.log("warn", "tokens.market", `Market data failed for ${token.symbol}: ${errorMessage(err)}`),
    );
    const fresh = this.store.getToken(chain, token.address)!;
    let flags: RiskFlag[] = [];
    try {
      flags = await this.chains.get(chain).analyzeToken(token.address);
    } catch (err) {
      flags.push({ code: "analysis_failed", severity: "warn", message: `On-chain analysis failed: ${errorMessage(err)}` });
    }
    flags.push(...marketFlags(fresh.market));
    this.store.setTokenRisk(chain, token.address, riskFrom(isTrustedIssuer(fresh) ? flags.map(asIssuerControl) : flags));
    return this.store.getToken(chain, token.address)!;
  }
}

/** The mint's own display multiplier is the token's count of shares, read with every check: Ondo and Backpack on Solana (ADR 0010, 0027). */
const mintSaysShares = (chain: ChainKey, provider: string): boolean => chain === "solana" && (provider === "ondo" || provider === "backpack");
/** The issuer's halt is a switch on the mint itself: Backpack's pausable mints (ADR 0027). */
export const mintSaysHalt = (chain: ChainKey, provider: string): boolean => chain === "solana" && provider === "backpack";

const symbolKey = (t: { chain: ChainKey; symbol: string; stock: { provider: string } }) => `${t.stock.provider}:${t.chain}:${t.symbol.toUpperCase()}`;
/** The issuer, the chain and the share; null for a list that gives no ISIN (Ondo, bStocks, Backpack). */
const shareKey = (t: { chain: ChainKey; stock: { provider: string; underlyingIsin?: string | null } }) =>
  t.stock.underlyingIsin ? `${t.stock.provider}:${t.chain}:${t.stock.underlyingIsin}` : null;

/** `logoUrl` is missing in a ranking cached by a version before logos were kept. */
type RankedRow = Pick<RankedAsset, "chain" | "address" | "rank" | "coingeckoId"> & { logoUrl?: string | null };

export function marketFlags(m: TokenMarket | null): RiskFlag[] {
  if (!m) return [{ code: "no_market_data", severity: "warn", message: "No DEX market data found for this token" }];
  const flags: RiskFlag[] = [];
  if (m.liquidityUsd !== null && m.liquidityUsd < 10_000)
    flags.push({ code: "very_low_liquidity", severity: "danger", message: `Liquidity is only $${Math.round(m.liquidityUsd).toLocaleString("en-US")}` });
  else if (m.liquidityUsd !== null && m.liquidityUsd < 100_000)
    flags.push({ code: "low_liquidity", severity: "warn", message: `Liquidity under $100k ($${Math.round(m.liquidityUsd).toLocaleString("en-US")})` });
  if (m.pairCreatedAt) {
    const ageDays = (Date.now() - Date.parse(m.pairCreatedAt)) / 86_400_000;
    if (ageDays < 3)
      flags.push({ code: "new_pair", severity: "warn", message: `Main pool is ${ageDays < 1 ? "less than a day" : `${Math.floor(ageDays)} days`} old` });
  }
  if (m.volume24hUsd !== null && m.volume24hUsd < 1_000) flags.push({ code: "low_volume", severity: "info", message: "Under $1k traded in 24h" });
  return flags;
}

/**
 * Regulated issuers keep controls on their tokens on purpose: xStocks and Ondo stocks, and USDC/USDT-style
 * top coins, can freeze accounts or have a permanent delegate for compliance. Holding them means trusting the
 * issuer anyway, so for these trusted assets those controls are shown as expected notes, not as alarms.
 * Risk never gates a buy; this only keeps the displayed level honest.
 */
const ISSUER_CONTROLS = new Set(["freeze_authority", "permanent_delegate", "mint_authority", "transfer_hook", "default_frozen", "pausable"]);
const TRUSTED_PROVIDERS = new Set<string>(TRUSTED_STOCK_PROVIDERS);

export function isTrustedIssuer(t: Pick<Token, "assetClass" | "stock" | "rank">): boolean {
  if (t.assetClass === "stock") return Boolean(t.stock && TRUSTED_PROVIDERS.has(t.stock.provider));
  return t.rank !== null && t.rank !== undefined;
}

export function asIssuerControl(f: RiskFlag): RiskFlag {
  return ISSUER_CONTROLS.has(f.code) && f.severity !== "info" ? { ...f, severity: "info", message: `${f.message} (expected for this regulated issuer)` } : f;
}

export function riskFrom(flags: RiskFlag[]): TokenRisk {
  const level = flags.some((f) => f.severity === "danger") ? "high" : flags.some((f) => f.severity === "warn") ? "medium" : "low";
  return { level, flags, checkedAt: new Date().toISOString() };
}

/** A reference share price fit to check a buy against, with where it came from and how old it is. */
export interface StockReference {
  priceUsd: number;
  /** Shares one token counts as (corporate-action multiplier). */
  unitsPerToken: number;
  /** The quote used (absent when a test supplies only the numbers). */
  quote?: ReferenceQuote;
  /** Other current quotes that agreed with it. */
  others?: ReferenceQuote[];
}

/** Around an announced multiplier change, this long before and after, a stock buy waits. */
const CORPORATE_ACTION_WINDOW_MS = 2 * 3_600_000;

/** After a split (or any move over SPLIT_MOVE): Ondo accepts moves up to 5% unattended and reviews larger ones by hand (its guide, ADR 0010). */
const SPLIT_WINDOW_MS = 24 * 3_600_000;
const SPLIT_MOVE = 0.05;
/** Seen on 2026-12-22: 0.0042 to 10.04 (487 Ondo mints), 0.1 to 8 (120 bStocks). A low ratio only holds a buy back, so it has no floor. */
const MAX_SHARES_PER_TOKEN = 20;

/** A change of a token's share count, and when it applied or applies (ms). */
interface RatioChange {
  next: number;
  at: number;
  reason: string | null;
  split?: boolean;
}
const isSplit = (from: number, to: number): boolean => Math.abs(to / from - 1) > SPLIT_MOVE;

/** The xStocks API gives the activation time without a unit: seconds or milliseconds since the epoch. */
function toEpochMs(value: number): number {
  return value < 1e12 ? value * 1000 : value;
}
