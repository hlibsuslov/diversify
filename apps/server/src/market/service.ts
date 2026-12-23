import type { ChainKey, TokenMarket } from "@diversify/shared";
import { errorMessage } from "../chains/registry.ts";
import { MarketStore, type TokenRef } from "../db/market-store.ts";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../engine/events.ts";
import { Breaker } from "../lib/backoff.ts";
import { QUOTES_SWEPT_KEY } from "../tokens/catalog.ts";
import { fetchCoinGeckoQuotes, type CoinGeckoOptions } from "../tokens/providers/coingecko.ts";
import { fetchLlamaPrices, LLAMA_BATCH } from "../tokens/providers/defillama.ts";
import { BATCH_SIZE as DEX_BATCH } from "../tokens/providers/dexscreener.ts";
import { PriceHistory } from "./price-history.ts";
import { ShareFigures } from "./shares.ts";

/**
 * CoinGecko's figures for the top 1000 every 30 min: 4 calls a sweep, ~5.8k a month. The Demo plan allows 100 calls/min and 10k
 * credits/month; the keyless API is limited per IP with no published number (docs.coingecko.com/reference/common-errors-rate-limit,
 * coingecko.com/en/api/pricing, read 2026-12-19). The daily rank sync writes the same figures and counts as a sweep.
 */
export const COINGECKO_SWEEP_MS = 30 * 60_000;
const QUOTE_CHAINS: readonly ChainKey[] = ["ethereum", "bsc", "solana"];

/** How often `tick` runs (app.ts). */
export const MARKET_TICK_MS = 30_000;

/**
 * Requests a tick may spend on each provider, so twice this a minute (docs/MARKET_DATA.md has the whole table). None of them is
 * Jupiter or a chain's RPC: real buys and the liquidity measurer need those.
 *
 * - dexscreener: 30 tokens a request; 8 a minute beside the 240 the shared pace allows, under the
 *   provider's 300. Each may bring one request to DefiLlama, whose price the pairs' are compared with.
 * - pools: DexScreener too, one token a request: the pools of tokens whose pair of the batch answer is not believed. With the above 48 a
 *   minute at most beside the shared 240.
 * - defillama: 50 tokens a request, for those DexScreener has no pair for (about 60% of the lists).
 * - history: DefiLlama too, daily closes of what was bought; a few requests after a first buy, then one or two a day.
 * - xstocks: one share a request, about 1,600 shares; 30 a minute of the 1,000 its answers allow (x-ratelimit-limit, 2026-12-22).
 * - edgar: 8 a minute of the 600 the SEC allows; about 1,000 companies, once a week.
 */
export const MARKET_BUDGET = { dexscreener: 4, pools: 20, defillama: 2, history: 2, xstocks: 15, edgar: 4 } as const;

const MIN = 60_000;
/** A token's DEX figures are asked for again once they are this old. */
const DUE_MS = { held: 5 * MIN, baskets: 5 * MIN, followed: 10 * MIN, visible: 10 * MIN, catalog: 6 * 60 * MIN } as const;
/** What a page showed stays ahead of the catalog this long. */
const VISIBLE_KEEP_MS = 5 * MIN;
const VISIBLE_MAX = 500;
/** Tokens without a pair waiting for DefiLlama; past it the oldest wait for DexScreener's next round. */
const NO_PAIR_MAX = 2_000;
/** Tokens of a request that failed are left alone this long, so that they don't hold up the rest. */
const RETRY_MS = 10 * MIN;

export interface MarketDataDeps {
  store: Store;
  bus: EventBus;
  chainEnabled: (chain: ChainKey) => boolean;
  /** DexScreener's figures for up to 30 tokens of one chain, stored (TokenCatalog.refreshMarket in the background). */
  refreshDex?: (chain: ChainKey, addresses: string[], onError: (message: string) => void, lists: { left: number }) => Promise<ReadonlyMap<string, TokenMarket>>;
  /** Whether the rest of the catalog is refreshed too; off: only what is in use or looked at. Default on. */
  sweepCatalog?: boolean;
  coingecko?: Omit<CoinGeckoOptions, "onError">;
  /** The operator's contact for SEC EDGAR; without one companies' market caps are off, and the figures say so. */
  secContact?: string | undefined;
  sweepMs?: number;
}

/** A token in use or on screen, and the age its figures may reach. */
interface Wanted {
  ref: TokenRef;
  dueMs: number;
}

const keyOf = (t: TokenRef) => `${t.chain}:${t.address}`;

/**
 * Keeps the market figures the panel shows (price, market cap, 24h volume and change) fresh, each with its source and time. Reads
 * never wait for it: a list shows what is stored, with its age, and the refresh replaces it. A failed fetch keeps the old values.
 *
 * Every tick spends a fixed budget per provider on the tokens that are due, most important first: held, in a basket, followed, just
 * shown on a page, then the rest of the catalog, oldest first.
 */
export class MarketDataService {
  private deps: MarketDataDeps;
  private rows: MarketStore;
  private shares: ShareFigures;
  private history: PriceHistory;
  private sweeping: Promise<number> | null = null;
  private ticking: Promise<void> | null = null;
  private stopped = false;
  /** Tokens a page showed, until when they count (ms). */
  private visible = new Map<string, { ref: TokenRef; until: number }>();
  /** Tokens of failed requests, until when they are left alone (ms). */
  private resting = new Map<string, number>();
  /** Tokens DexScreener answered it has no pair for, still to be asked of DefiLlama. */
  private noPair = new Map<string, TokenRef>();
  private breakers = new Map<string, Breaker>();

  constructor(deps: MarketDataDeps) {
    this.deps = deps;
    this.rows = new MarketStore(deps.store);
    this.shares = new ShareFigures(deps.store, deps.secContact);
    this.history = new PriceHistory(deps.store);
  }

  private chains(): ChainKey[] {
    return QUOTE_CHAINS.filter((c) => this.deps.chainEnabled(c));
  }

  /** Writes CoinGecko's figures to every token of each ranked asset, on every chain. Returns tokens written; 0 when skipped. */
  sweepCoinGecko(force = false): Promise<number> {
    this.sweeping ??= this.runCoinGecko(force).finally(() => (this.sweeping = null));
    return this.sweeping;
  }

  private async runCoinGecko(force: boolean): Promise<number> {
    const { store, bus } = this.deps;
    if (!store.getSettings().marketData.tokenLists || this.chains().length === 0) return 0;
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

  /** Tokens a page just showed: refreshed ahead of the rest of the catalog when their figures are due. */
  noteVisible(tokens: readonly TokenRef[]): void {
    const until = Date.now() + VISIBLE_KEEP_MS;
    for (const { chain, address } of tokens) {
      if (!QUOTE_CHAINS.includes(chain)) continue;
      // Taken out and put back at the end: over the cap, the page seen longest ago gives way.
      this.visible.delete(`${chain}:${address}`);
      this.visible.set(`${chain}:${address}`, { ref: { chain, address }, until });
    }
    for (const key of this.visible.keys()) {
      if (this.visible.size <= VISIBLE_MAX) break;
      this.visible.delete(key);
    }
  }

  /** One round of refreshes within the budget. Never throws; a call while one runs shares it. */
  tick(): Promise<void> {
    this.ticking ??= this.runTick().finally(() => (this.ticking = null));
    return this.ticking;
  }

  /** No request or write starts after this. */
  stop(): void {
    this.stopped = true;
  }

  private async runTick(): Promise<void> {
    const chains = this.chains();
    if (chains.length === 0) return;
    const wanted = this.wanted(chains);
    const refs = wanted.map((w) => w.ref);
    const sweep = this.deps.sweepCatalog !== false;
    await this.lane("dexscreener", "DexScreener", (fail) => this.refreshDex(chains, wanted, sweep, fail));
    await this.lane("defillama", "DefiLlama", (fail) => this.refreshLlama(fail));
    await this.lane("history", "DefiLlama", (fail) => this.history.refresh(chains, MARKET_BUDGET.history, fail, () => this.stopped));
    // The issuers' lists and what they say of a share go together: one switch in the settings.
    if (!this.deps.store.getSettings().marketData.tokenLists) return;
    await this.lane("xstocks", "The xStocks API", (fail) => this.shares.refreshPrices(chains, refs, MARKET_BUDGET.xstocks, sweep, fail));
    await this.lane("edgar", "SEC EDGAR", (fail) => this.shares.refreshCompanies(chains, refs, MARKET_BUDGET.edgar, sweep, fail));
  }

  /**
   * Runs one provider's part of a tick. It reports a failure through `fail`; after one the provider is left alone for a growing time
   * (2 to 30 min), because its limits are shared with the prices buys ask for.
   */
  private async lane(id: string, label: string, run: (fail: (message: string) => void) => Promise<void>): Promise<void> {
    const breaker = this.breakers.get(id) ?? new Breaker({ threshold: 1, baseMs: 2 * MIN, capMs: 30 * MIN });
    this.breakers.set(id, breaker);
    if (this.stopped || !breaker.canTry()) return;
    let failure: string | null = null;
    try {
      await run((message) => (failure ??= message));
    } catch (err) {
      failure = errorMessage(err);
    }
    if (this.stopped) return;
    if (failure === null) return breaker.success();
    breaker.failure(failure);
    this.deps.bus.logThrottled(`market:${id}`, 6 * 3_600_000, "warn", "market.data", `${label} did not answer, keeping the last figures: ${failure}`);
  }

  /** The tokens in use or on screen, most important first, each with the age its figures may reach. */
  private wanted(chains: readonly ChainKey[]): Wanted[] {
    const { held, baskets, followed } = this.rows.inUse(chains);
    const now = Date.now();
    for (const [key, v] of this.visible) if (v.until < now) this.visible.delete(key);
    const out = new Map<string, Wanted>();
    const add = (refs: readonly TokenRef[], dueMs: number) => {
      for (const ref of refs) if (!out.has(keyOf(ref)) && chains.includes(ref.chain)) out.set(keyOf(ref), { ref, dueMs });
    };
    add(held, DUE_MS.held);
    add(baskets, DUE_MS.baskets);
    add(followed, DUE_MS.followed);
    // The page seen last first.
    add([...this.visible.values()].map((v) => v.ref).reverse(), DUE_MS.visible);
    return [...out.values()];
  }

  private async refreshDex(chains: readonly ChainKey[], wanted: readonly Wanted[], sweep: boolean, fail: (message: string) => void): Promise<void> {
    const { refreshDex, store } = this.deps;
    if (!refreshDex || !store.getSettings().marketData.dexscreener) return;
    const now = Date.now();
    for (const [key, until] of this.resting) if (until < now) this.resting.delete(key);
    const lists = { left: MARKET_BUDGET.pools };
    const batches: { chain: ChainKey; addresses: string[] }[] = [];
    const taken = new Set<string>();
    const take = (ref: TokenRef) => {
      if (taken.has(keyOf(ref)) || this.resting.has(keyOf(ref))) return;
      let batch = batches.find((b) => b.chain === ref.chain && b.addresses.length < DEX_BATCH);
      if (!batch) {
        if (batches.length >= MARKET_BUDGET.dexscreener) return;
        batch = { chain: ref.chain, addresses: [] };
        batches.push(batch);
      }
      batch.addresses.push(ref.address);
      taken.add(keyOf(ref));
    };
    for (const { ref, dueMs } of wanted) if (now - this.rows.dexCheckedAt(ref) >= dueMs) take(ref);
    if (sweep) {
      const room = MARKET_BUDGET.dexscreener * DEX_BATCH;
      if (taken.size < room) for (const ref of this.rows.dexDue(chains, now - DUE_MS.catalog, room + this.resting.size)) take(ref);
    }
    for (const { chain, addresses } of batches) {
      if (this.stopped) return;
      let failed = false;
      const onError = (message: string) => {
        failed = true;
        fail(message);
      };
      const found = await refreshDex(chain, addresses, onError, lists);
      if (!failed) {
        for (const address of addresses) if (!found.has(address)) this.askLlama({ chain, address });
        continue;
      }
      for (const address of addresses) this.resting.set(keyOf({ chain, address }), Date.now() + RETRY_MS);
      return;
    }
  }

  private askLlama(ref: TokenRef): void {
    // The asset's own quote is the better figure.
    if (this.deps.store.getToken(ref.chain, ref.address)?.quote?.scope === "asset") return;
    this.noPair.set(keyOf(ref), ref);
    const oldest = this.noPair.keys().next();
    if (this.noPair.size > NO_PAIR_MAX && !oldest.done) this.noPair.delete(oldest.value);
  }

  private async refreshLlama(fail: (message: string) => void): Promise<void> {
    for (let i = 0; i < MARKET_BUDGET.defillama && this.noPair.size > 0 && !this.stopped; i++) {
      const refs = [...this.noPair.values()].slice(0, LLAMA_BATCH);
      const prices = await fetchLlamaPrices(refs, { onError: fail });
      // Failed: they stay in the queue for the next round.
      if (!prices || this.stopped) return;
      for (const ref of refs) this.noPair.delete(keyOf(ref));
      this.deps.store.setTokenQuotes(
        prices.map(({ chain, address, priceUsd, asOf }) => ({
          chain,
          address,
          quote: { priceUsd, marketCapUsd: null, volume24hUsd: null, change24hPct: null, scope: "token", source: "defillama", asOf },
        })),
      );
    }
  }
}
