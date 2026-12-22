import {
  listingHold,
  marketPhaseAt,
  nextPolicyBuy,
  type PricingPolicy,
  type ProviderStatus,
  type ReferenceCoverage,
  type StockInfo,
  type Token,
} from "@diversify/shared";
import { z } from "zod";
import type { Store } from "../db/store.ts";
import { Breaker } from "../lib/backoff.ts";
import { isUsMarketOpen, usSessionAt } from "../engine/market-hours.ts";
import { NO_EXTENDED_SOURCE, type PricingCheck } from "../engine/pricing-policy.ts";
import { createPacer, getJson } from "./providers/http.ts";
import { readXStockPrice } from "./providers/xstocks.ts";

/**
 * Reference prices of the shares behind tokenized stocks, from several independent sources.
 *
 * - Sources: the issuer's own API (xStocks; Ondo tokens use the xStocks price of the same share) and, when an API key is configured,
 *   Pyth's US equity feeds (Equity.US.<TICKER>/USD). Never the token's own pool or a feed of the token (Pyth's Crypto.<X>X/USD):
 *   a price can't vouch for itself.
 * - A quote has two times: when the source set it (Pyth's publish_time) and when it was fetched. The issuer API gives no quote time,
 *   so its quote counts as current only while the US session or, as it prices them, pre-market and after-hours are running; at
 *   night and on weekends it is the last close, which is not a price for a token that trades around the clock. Pyth's equity feed stops publishing outside the session, so its quote ages out by itself.
 * - Overnight (20:00 to 04:00 New York, into a trading day) the issuer trades 24/5 (its API: tradingHoursMode "TwentyFourFive",
 *   a period "overnight" with its own order limits), but its quote still carries no time. It counts as current overnight only
 *   while it has moved away from the last quote the same source gave in the session before: an unchanged quote is the close.
 * - Two current quotes that disagree by more than MAX_DIVERGENCE_PCT mean one is wrong: no reference (the buy waits).
 * - A strategy's pricing policy (shared/pricing-policy.ts) narrows what counts: EXTENDED_HOURS takes only sources that price
 *   pre-market and after-hours (`extendedHours`: the issuer API); ADAPTIVE outside the regular
 *   session needs two independent current quotes that agree within the premium limit.
 * - A Pyth quote whose confidence interval is wider than MAX_CONFIDENCE_PCT of the price is not used.
 * - The last good quote of each token is kept (never overwritten by an empty answer) and reused while it is still current.
 * - Each source has a rate limit, a short cache, and a circuit breaker: consecutive failures skip it for a growing, jittered wait.
 *
 * The result is deterministic for the same quotes and clock: no model or heuristic decides whether a price is fair.
 */

export const MAX_QUOTE_AGE_MS = 5 * 60_000;
export const MAX_DIVERGENCE_PCT = 2;
export const MAX_CONFIDENCE_PCT = 1;
const CACHE_MS = 60_000;

export interface ReferenceQuote {
  /** USD per share of the underlying. */
  priceUsd: number;
  source: string;
  /** Unix ms when the source set the price; null when it doesn't say (the issuer API). */
  quoteTime: number | null;
  /** Unix ms when it was fetched. */
  fetchedAt: number;
  /** Confidence interval as a share of the price, percent; null when the source gives none. */
  confidencePct: number | null;
}

export type ReferenceFailureCode = "no_reference_price" | "session_closed" | "diverged" | "corporate_action";
/** A last close is taken for the price outside the session only this long after it was set (a weekend and a holiday). */
export const LAST_CLOSE_MAX_AGE_MS = 4 * 24 * 3_600_000;
export type ReferenceCheck =
  | { ok: true; quote: ReferenceQuote; others: ReferenceQuote[] }
  | { ok: false; code: ReferenceFailureCode; reason: string; untilMs?: number; check: PricingCheck };

interface RawQuote {
  priceUsd: number;
  quoteTime: number | null;
  confidencePct: number | null;
}

export interface ReferenceProvider {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
  /** The source prices the share in pre-market and after-hours as well (its quotes carry a time and are current then). */
  readonly extendedHours?: boolean;
  /** The source may price the share overnight too: its quote then counts only while it moves (see the service). */
  readonly overnight?: boolean;
  supports(token: Token): boolean;
  /** Null: the source has no price for it right now (an answer, not a failure). Throws on failure. */
  fetch(token: Token): Promise<RawQuote | null>;
}

/** The xStocks symbol whose price stands for this token's share: its own (xStocks) or `${ticker}x` (Ondo, bStocks). */
function issuerSymbol(token: Token): string | null {
  const stock = token.stock;
  if (!stock) return null;
  if (stock.provider === "xstocks") return token.symbol;
  return stock.ticker ? `${stock.ticker}x` : null;
}

export class XStocksReference implements ReferenceProvider {
  readonly id = "xstocks";
  readonly label = "xStocks (issuer API)";
  readonly configured = true;
  /** The issuer API's quote follows the share in pre-market and after-hours (it moves minute to minute then). */
  readonly extendedHours = true;
  /** The issuer trades 24/5 with an overnight period: its quote may follow the share overnight, counted only while it moves. */
  readonly overnight = true;
  supports(token: Token): boolean {
    return issuerSymbol(token) !== null;
  }
  async fetch(token: Token): Promise<RawQuote | null> {
    const symbol = issuerSymbol(token);
    if (!symbol) return null;
    const res = await readXStockPrice(symbol, { timeoutMs: 10_000 });
    if (!res.ok) throw new Error(res.error);
    return res.quote === null ? null : { priceUsd: res.quote, quoteTime: null, confidencePct: null };
  }
}

const PythFeeds = z.array(z.looseObject({ id: z.string(), attributes: z.looseObject({ symbol: z.string().optional() }) }));
const PythLatest = z.looseObject({
  parsed: z
    .array(
      z.looseObject({ id: z.string(), price: z.looseObject({ price: z.string(), conf: z.string(), expo: z.number().int(), publish_time: z.number().int() }) }),
    )
    .nullable(),
});
const TICKER = /^[A-Z0-9.]{1,12}$/;

/**
 * Pyth US equity feeds through Hermes. Hermes requires an API key for prices (Authorization: Bearer); without one this source is
 * listed as not configured and never called. Only `Equity.US.<TICKER>/USD` is used: the share itself, not the token.
 */
export class PythReference implements ReferenceProvider {
  readonly id = "pyth";
  readonly label = "Pyth (US equity feeds)";
  readonly configured: boolean;
  private baseUrl: string;
  private apiKey: string | undefined;
  private feedIds = new Map<string, string | null>();
  private pace = createPacer();

  constructor(opts: { apiKey?: string; baseUrl?: string }) {
    this.apiKey = opts.apiKey || undefined;
    this.baseUrl = (opts.baseUrl ?? "https://pyth.dourolabs.app/hermes").replace(/\/+$/, "");
    this.configured = this.apiKey !== undefined;
  }
  supports(token: Token): boolean {
    // The feeds are US listings: a share listed elsewhere would read another company's price under the same letters.
    return this.configured && TICKER.test(token.stock?.ticker ?? "") && listingHold(token) === null;
  }
  private headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }
  private async feedId(ticker: string): Promise<string | null> {
    if (this.feedIds.has(ticker)) return this.feedIds.get(ticker)!;
    await this.pace(200);
    const url = `${this.baseUrl}/v2/price_feeds?${new URLSearchParams({ query: ticker, asset_type: "equity" })}`;
    const res = await getJson(url, PythFeeds, "pyth-feeds", 10_000, { headers: this.headers() });
    if (!res.ok) throw new Error(res.error);
    const id = res.data.find((f) => f.attributes.symbol === `Equity.US.${ticker}/USD`)?.id ?? null;
    this.feedIds.set(ticker, id);
    return id;
  }
  async fetch(token: Token): Promise<RawQuote | null> {
    const ticker = token.stock?.ticker ?? "";
    if (!this.configured || !TICKER.test(ticker)) return null;
    const id = await this.feedId(ticker);
    if (!id) return null;
    await this.pace(200);
    const url = `${this.baseUrl}/v2/updates/price/latest?${new URLSearchParams({ "ids[]": id, parsed: "true" })}`;
    const res = await getJson(url, PythLatest, "pyth-price", 10_000, { headers: this.headers() });
    if (!res.ok) throw new Error(res.error);
    const p = res.data.parsed?.find((x) => x.id.replace(/^0x/, "") === id.replace(/^0x/, ""))?.price;
    if (!p) return null;
    // Divided rather than multiplied by a negative power of ten: 60123456e-5 would come out as 601.2345600000001.
    const scaled = (v: string) => (p.expo < 0 ? Number(v) / 10 ** -p.expo : Number(v) * 10 ** p.expo);
    const price = scaled(p.price);
    if (!(price > 0) || !Number.isFinite(price)) return null;
    return { priceUsd: price, quoteTime: p.publish_time * 1000, confidencePct: (scaled(p.conf) / price) * 100 };
  }
}

interface Stored {
  priceUsd: number;
  source: string;
  quoteTime: number | null;
  fetchedAt: number;
  confidencePct: number | null;
}

export class ReferencePriceService {
  private store: Store;
  private providers: ReferenceProvider[];
  private breakers = new Map<string, Breaker>();
  private cache = new Map<string, { quote: RawQuote | null; at: number }>();
  private now: () => number;

  constructor(store: Store, providers: ReferenceProvider[], opts: { now?: () => number; random?: () => number } = {}) {
    this.store = store;
    this.providers = providers;
    this.now = opts.now ?? (() => Date.now());
    for (const p of providers) this.breakers.set(p.id, new Breaker({ ...(opts.random ? { random: opts.random } : {}) }));
  }

  /**
   * A current, agreed reference price of the token's share, or why there is none. With `allowLastClose` (the strategy's explicit
   * closedMarket "last_close" policy) a closed market falls back to the last quote taken during a session, at most four days old,
   * marked as such: the premium is still checked, against that close. `policy` is the strategy's pricing policy (left out: any
   * time, a current price only); `maxSpreadPct` the premium limit that ADAPTIVE's two outside quotes have to agree within.
   */
  async check(token: Token, opts: { allowLastClose?: boolean; policy?: PricingPolicy; maxSpreadPct?: number } = {}): Promise<ReferenceCheck> {
    const now = this.now();
    const session = usSessionAt(new Date(now));
    const open = session === "regular";
    const phase = marketPhaseAt(new Date(now));
    // An untimed quote stands for the price now in the regular session, and in pre-market and after-hours too when its source
    // prices those hours (the issuer API's quote moves with them); overnight, when its source trades then and the quote has moved
    // since that source's last session quote.
    // `fresh`: a quote just read. Only those can show the overnight quote moving (an older one read again would reset what was seen).
    const live = (source: string, priceUsd: number, fresh = true) =>
      open ||
      ((session === "pre" || session === "post") && this.coversExtendedHours(source)) ||
      (fresh && phase === "overnight" && this.coversOvernight(source) && this.movedSinceSession(source, token, priceUsd, now));
    const policy = opts.policy ?? "TWENTY_FOUR_SEVEN_VERIFIED";
    // In pre-market and after-hours an EXTENDED_HOURS buy takes only the prices of sources that cover those hours.
    const extendedOnly = policy === "EXTENDED_HOURS" && (session === "pre" || session === "post");
    const covers = (source: string) => !extendedOnly || this.providers.find((p) => p.id === source)?.extendedHours === true;
    const fresh: ReferenceQuote[] = [];
    for (const provider of this.providers) {
      if (!provider.configured || !provider.supports(token)) continue;
      const raw = await this.read(provider, token, now);
      if (!raw) continue;
      const quote: ReferenceQuote = { ...raw, source: provider.id, fetchedAt: raw.fetchedAt };
      if (session !== "closed" && raw.quoteTime === null && live(provider.id, raw.priceUsd)) this.rememberSession(provider.id, token, raw.priceUsd, now);
      if (
        this.current(quote, now, live(provider.id, quote.priceUsd)) &&
        (quote.confidencePct === null || quote.confidencePct <= MAX_CONFIDENCE_PCT) &&
        covers(provider.id)
      )
        fresh.push(quote);
    }
    // Nothing current from any source right now: the last good quote, if it is still current itself.
    if (fresh.length === 0) {
      const last = this.lastGood(token);
      if (last && this.current(last, now, live(last.source, last.priceUsd, false)) && covers(last.source)) fresh.push(last);
    }
    if (fresh.length === 0) {
      if (!open && opts.allowLastClose) {
        const last = this.lastGood(token);
        const inSession = last && isUsMarketOpen(new Date(last.quoteTime ?? last.fetchedAt));
        if (last && inSession && now - (last.quoteTime ?? last.fetchedAt) <= LAST_CLOSE_MAX_AGE_MS) {
          return { ok: true, quote: { ...last, source: `last_close:${last.source}` }, others: [] };
        }
      }
      if (extendedOnly) {
        return { ok: false, code: "no_reference_price", reason: "no current extended-hours reference share price from any source", check: "reference_price" };
      }
      if (!open) {
        const extendedSource = policy === "EXTENDED_HOURS" && this.hasExtendedSource();
        const reason =
          phase === "overnight" && this.hasOvernightSource()
            ? "overnight the issuer's share price has not moved since the session closed, so it is not a current price; waiting"
            : extendedSource
              ? "the US market is closed (no pre-market or after-hours session now); waiting for the next session"
              : "the US market is closed and the last close is not a current price; waiting for the session";
        // Until the policy's next window with a priced session; a window that is open now by the calendar (overnight, its quote
        // not moving yet) is looked at again after the usual wait, not at once.
        const next = nextPolicyBuy(policy, new Date(now), this.coverage());
        const untilMs = next.now ? undefined : next.at.getTime();
        return {
          ok: false,
          code: "session_closed",
          // Said plainly: a policy for extended hours with no source for them is the strict one.
          reason: policy === "EXTENDED_HOURS" && !extendedSource ? `${reason} (${NO_EXTENDED_SOURCE})` : reason,
          ...(untilMs !== undefined ? { untilMs } : {}),
          check: "market_session",
        };
      }
      return { ok: false, code: "no_reference_price", reason: "no current reference share price from any source", check: "reference_price" };
    }
    // Outside the regular session ADAPTIVE trusts nothing alone: two independent sources, agreeing within the premium limit.
    const confirmed = policy === "ADAPTIVE" && !open;
    const sources = new Set(fresh.map((q) => q.source));
    if (confirmed && sources.size < 2) {
      return {
        ok: false,
        code: "no_reference_price",
        reason: `outside the regular US session two independent current reference prices are needed; ${sources.size} found`,
        check: "reference_agreement",
      };
    }
    const limit = confirmed ? Math.min(MAX_DIVERGENCE_PCT, opts.maxSpreadPct ?? MAX_DIVERGENCE_PCT) : MAX_DIVERGENCE_PCT;
    const prices = fresh.map((q) => q.priceUsd);
    const spreadPct = (Math.max(...prices) / Math.min(...prices) - 1) * 100;
    if (fresh.length > 1 && spreadPct > limit) {
      const detail = fresh.map((q) => `${q.source} $${q.priceUsd.toFixed(2)}`).join(", ");
      return { ok: false, code: "diverged", reason: `reference prices disagree by ${spreadPct.toFixed(2)}% (${detail})`, check: "reference_agreement" };
    }
    const [quote, ...others] = fresh as [ReferenceQuote, ...ReferenceQuote[]];
    this.remember(token, quote);
    return { ok: true, quote, others };
  }

  /** Whether a configured source prices the share in pre-market and after-hours (what EXTENDED_HOURS needs to differ from STRICT_MARKET_HOURS). */
  hasExtendedSource(): boolean {
    return this.providers.some((p) => p.configured && p.extendedHours === true);
  }

  /** Whether the source with this id prices extended hours. */
  coversExtendedHours(id: string): boolean {
    return this.providers.some((p) => p.id === id && p.extendedHours === true);
  }

  /** Whether a configured source may price the share overnight (its quote then counts only while it moves). */
  hasOvernightSource(): boolean {
    return this.providers.some((p) => p.configured && p.overnight === true);
  }

  coversOvernight(id: string): boolean {
    return this.providers.some((p) => p.id === id && p.overnight === true);
  }

  /** How many configured sources price each part of the day (what the panel and the policies' windows work from). */
  coverage(): ReferenceCoverage {
    const configured = this.providers.filter((p) => p.configured);
    return {
      regular: configured.length,
      extended: configured.filter((p) => p.extendedHours === true).length,
      overnight: configured.filter((p) => p.overnight === true).length,
    };
  }

  /** The last untimed quote a source gave during a session (pre-market, regular, after-hours): what an overnight quote has to move from. */
  private rememberSession(source: string, token: Token, priceUsd: number, now: number): void {
    this.store.setKv(`refsession:${source}:${token.chain}:${token.address}`, { priceUsd, at: now });
  }

  /**
   * An overnight quote that is moving: the source quoted in the session before (at most a day ago), and this night the quote was seen
   * to change within MAX_QUOTE_AGE_MS. A change made before the first read of the night proves nothing (the after-hours close can
   * differ from what was fetched last in the session), and a quote that moved once and froze is a stale print, not a current price.
   */
  private movedSinceSession(source: string, token: Token, priceUsd: number, now: number): boolean {
    const last = this.store.getKv<{ priceUsd: number; at: number }>(`refsession:${source}:${token.chain}:${token.address}`);
    if (last === null || now - last.at > 24 * 3_600_000) return false;
    const key = `refnight:${source}:${token.chain}:${token.address}`;
    const seen = this.store.getKv<{ priceUsd: number; changedAt: number | null; at: number }>(key);
    if (!seen || now - seen.at > 24 * 3_600_000) {
      // The first read of the night only sets where the quote stands: a price that changed before it may be hours old.
      this.store.setKv(key, { priceUsd, changedAt: null, at: now });
      return false;
    }
    if (seen.priceUsd !== priceUsd) {
      this.store.setKv(key, { priceUsd, changedAt: now, at: now });
      return true;
    }
    return seen.changedAt !== null && now - seen.changedAt <= MAX_QUOTE_AGE_MS;
  }

  /** Whether a quote can stand for the price now: set recently by its source, or (no quote time) fetched recently while `live`. */
  private current(q: { quoteTime: number | null; fetchedAt: number }, now: number, live: boolean): boolean {
    if (q.quoteTime !== null) return now - q.quoteTime <= MAX_QUOTE_AGE_MS;
    return live && now - q.fetchedAt <= MAX_QUOTE_AGE_MS;
  }

  private async read(provider: ReferenceProvider, token: Token, now: number): Promise<(RawQuote & { fetchedAt: number }) | null> {
    const key = `${provider.id}:${token.chain}:${token.address}`;
    const hit = this.cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.quote && { ...hit.quote, fetchedAt: hit.at };
    const breaker = this.breakers.get(provider.id)!;
    if (!breaker.canTry(now)) return null;
    try {
      const quote = await provider.fetch(token);
      breaker.success(now);
      this.cache.set(key, { quote, at: now });
      return quote && { ...quote, fetchedAt: now };
    } catch (err) {
      breaker.failure(err instanceof Error ? err.message : String(err), now);
      return null;
    }
  }

  private lastGood(token: Token): ReferenceQuote | null {
    const s = this.store.getKv<Stored>(`refprice:${token.chain}:${token.address}`);
    if (s) return { ...s };
    // A price stored with the token before this service existed: the issuer's, fetched at referenceAt, with no quote time.
    const stock = token.stock;
    if (stock?.referencePriceUsd && stock.referencePriceUsd > 0 && stock.referenceAt) {
      return { priceUsd: stock.referencePriceUsd, source: "stored", quoteTime: null, fetchedAt: Date.parse(stock.referenceAt), confidencePct: null };
    }
    return null;
  }

  /** Keeps the last good quote; an empty answer never replaces it. The token's stock info shows it in the panel. */
  private remember(token: Token, q: ReferenceQuote): void {
    this.store.setKv(`refprice:${token.chain}:${token.address}`, {
      priceUsd: q.priceUsd,
      source: q.source,
      quoteTime: q.quoteTime,
      fetchedAt: q.fetchedAt,
      confidencePct: q.confidencePct,
    } satisfies Stored);
    const stock = this.store.getToken(token.chain, token.address)?.stock;
    if (stock) {
      const info: StockInfo = { ...stock, referencePriceUsd: q.priceUsd, referenceAt: new Date(q.quoteTime ?? q.fetchedAt).toISOString() };
      this.store.setTokenStock(token.chain, token.address, info);
    }
  }

  /** Forgets the cached answers and the sources' health (tests; a change of providers). Stored last good quotes stay. */
  clearCache(): void {
    this.cache.clear();
    for (const id of this.breakers.keys()) this.breakers.set(id, new Breaker());
  }

  status(): ProviderStatus[] {
    const now = this.now();
    return this.providers.map((p) => {
      const b = this.breakers.get(p.id)!;
      return {
        id: p.id,
        kind: "reference_price" as const,
        label: p.label,
        configured: p.configured,
        state: p.configured ? b.state(now) : ("disabled" as const),
        consecutiveFailures: b.failures,
        lastError: b.lastError,
        lastSuccessAt: b.lastSuccessAt === null ? null : new Date(b.lastSuccessAt).toISOString(),
        openUntil: b.openUntil > now ? new Date(b.openUntil).toISOString() : null,
      };
    });
  }
}
