import { assetKindOf, marketPhaseAt, type ChainKey, type MarketQuote } from "@diversify/shared";
import { MarketStore, type TokenRef } from "../db/market-store.ts";
import type { Store } from "../db/store.ts";
import { fetchEdgarTickers, fetchSharesOutstanding } from "../tokens/providers/edgar.ts";
import { readXStockPrice } from "../tokens/providers/xstocks.ts";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** A share's price is asked for again after this: for tokens in use or on screen, and for the rest. */
const PRICE_DUE_MS = { wanted: 15 * MIN, catalog: 3 * 60 * MIN } as const;
/** Share counts change with quarterly reports; the SEC's ticker list rarely. */
const COUNT_DUE_MS = 7 * DAY;
const CIKS_DUE_MS = 30 * DAY;
/** Companies settled in one round at most: those the SEC doesn't list cost no request, only writes. */
const COMPANIES_PER_ROUND = 20;
const CIKS_KEY = "market.edgarCiks";
/** How long the list of the catalog's shares is reused: it changes with a sync of the issuers' lists. */
const LIST_MS = 10 * MIN;

/** One share and every token of it, whoever issued them and wherever. */
interface Share {
  /** The issuer API's name of it: the xStocks token's own symbol, `${ticker}x` for the other issuers' tokens. */
  symbol: string;
  ticker: string;
  fund: boolean;
  refs: TokenRef[];
}

type Cap = Pick<MarketQuote, "marketCapUsd" | "marketCapSource" | "sharesAsOf" | "marketCapMissing">;

/** The last moment up to `now` when the share was trading somewhere the issuer prices (24/5): what a quote read now is as of. */
export function lastPriced(now: number): number {
  let t = now;
  // Two weeks back at most, in quarters of an hour, then to the minute.
  for (let i = 0; i < 14 * 96 && marketPhaseAt(new Date(t)) === "closed"; i++) t -= 15 * MIN;
  while (t < now && marketPhaseAt(new Date(Math.min(now, t + MIN))) !== "closed") t = Math.min(now, t + MIN);
  return t;
}

/**
 * The figures of tokenized stocks: the share's price from the xStocks API, and the company's market cap from SEC EDGAR's share count.
 * For show only: the price a buy is checked against is read by tokens/reference-prices.ts, which this neither feeds nor reads.
 */
export class ShareFigures {
  private readonly store: Store;
  private readonly rows: MarketStore;
  private readonly secContact: string | undefined;
  private list: { at: number; shares: Share[]; byToken: Map<string, Share> } | null = null;
  /** When each share's price was last asked for (ms). After a restart all are asked for once more. */
  private askedAt = new Map<string, number>();
  private ciks: { at: number; map: Record<string, number> } | null = null;

  constructor(store: Store, secContact: string | undefined) {
    this.store = store;
    this.rows = new MarketStore(store);
    this.secContact = secContact;
  }

  /** Whether companies' share counts may be asked for: only with the operator's contact for the SEC. */
  get edgarOn(): boolean {
    return this.secContact !== undefined;
  }

  private shares(chains: readonly ChainKey[]) {
    if (this.list && Date.now() - this.list.at < LIST_MS) return this.list;
    const shares = new Map<string, Share>();
    for (const t of this.rows.stockTokens(chains)) {
      const symbol = t.provider === "xstocks" ? t.symbol : `${t.ticker}x`;
      const share = shares.get(symbol);
      if (share) share.refs.push({ chain: t.chain, address: t.address });
      else {
        const fund = assetKindOf({ ...t, assetClass: "stock", stock: { ticker: t.ticker } }) === "etf";
        shares.set(symbol, { symbol, ticker: t.ticker.toUpperCase(), fund, refs: [{ chain: t.chain, address: t.address }] });
      }
    }
    const all = [...shares.values()];
    this.list = { at: Date.now(), shares: all, byToken: new Map(all.flatMap((s) => s.refs.map((r) => [`${r.chain}:${r.address}`, s] as const))) };
    return this.list;
  }

  /** The shares of these tokens first, in their order, then the others. */
  private ordered(chains: readonly ChainKey[], wanted: readonly TokenRef[]): { first: Share[]; rest: Share[] } {
    const { shares, byToken } = this.shares(chains);
    const first = new Set(wanted.flatMap((r) => byToken.get(`${r.chain}:${r.address}`) ?? []));
    return { first: [...first], rest: shares.filter((s) => !first.has(s)) };
  }

  /** Asks for at most `budget` prices that are due: of the wanted tokens' shares first, then the rest, oldest first. */
  async refreshPrices(chains: readonly ChainKey[], wanted: readonly TokenRef[], budget: number, sweep: boolean, fail: (m: string) => void): Promise<void> {
    const now = Date.now();
    const traded = lastPriced(now);
    const asked = (s: Share) => this.askedAt.get(s.symbol) ?? 0;
    // With no session since the last answer the price can't have moved.
    const due = (s: Share, ms: number) => now - asked(s) >= ms && asked(s) < traded;
    const { first, rest } = this.ordered(chains, wanted);
    const picked = first.filter((s) => due(s, PRICE_DUE_MS.wanted)).slice(0, budget);
    if (sweep && picked.length < budget)
      picked.push(
        ...rest
          .filter((s) => due(s, PRICE_DUE_MS.catalog))
          .sort((a, b) => asked(a) - asked(b))
          .slice(0, budget - picked.length),
      );
    for (const share of picked) {
      const res = await readXStockPrice(share.symbol, { ownPace: true });
      // A failure counts as asked too, so that one share can't hold up the others.
      this.askedAt.set(share.symbol, Date.now());
      if (!res.ok) return fail(res.error);
      if (res.quote !== null) this.write(share, res.quote, this.asOf(share, res.quote, now, traded));
    }
  }

  /** The API gives no time. Overnight an unmoved quote is still the session's last one (reference-prices.ts treats it so too). */
  private asOf(share: Share, priceUsd: number, now: number, traded: number): string {
    const before = this.quoteOf(share);
    if (before?.priceUsd === priceUsd && marketPhaseAt(new Date(now)) === "overnight") return before.asOf;
    return new Date(traded).toISOString();
  }

  private quoteOf(share: Share): MarketQuote | null {
    const quote = share.refs[0] && this.store.getToken(share.refs[0].chain, share.refs[0].address)?.quote;
    return quote?.source === "xstocks" ? quote : null;
  }

  private write(share: Share, priceUsd: number, asOf: string): void {
    this.store.setShareQuote(share.refs, {
      priceUsd,
      ...this.capOf(share, priceUsd),
      volume24hUsd: null,
      change24hPct: null,
      scope: "asset",
      source: "xstocks",
      asOf,
    });
  }

  /**
   * Whether the ticker is the one the SEC lists: the issuer names a US share `${ticker}x`, and one listed elsewhere differently (ABI.BEx
   * for ABIB), whose ticker may be another company's in the US.
   */
  private listedInUs = (s: Share) => s.symbol.toUpperCase() === `${s.ticker}X`;

  private capOf(share: Share, priceUsd: number): Cap {
    if (share.fund) return { marketCapUsd: null };
    if (!this.edgarOn) return { marketCapUsd: null, marketCapMissing: "off" };
    const count = this.listedInUs(share) ? this.rows.companyShares(share.ticker) : { shares: null };
    if (count === null) return { marketCapUsd: null, marketCapMissing: "pending" };
    if (count.shares === null) return { marketCapUsd: null, marketCapMissing: "unreported" };
    return { marketCapUsd: Math.round(count.shares.shares * priceUsd), marketCapSource: "sec-edgar", sharesAsOf: count.shares.asOf };
  }

  /** Asks SEC EDGAR for at most `budget` answers: the ticker list when it is old, then share counts of companies that are due. */
  async refreshCompanies(chains: readonly ChainKey[], wanted: readonly TokenRef[], budget: number, sweep: boolean, fail: (m: string) => void): Promise<void> {
    if (this.secContact === undefined) return;
    const opts = { contact: this.secContact, onError: fail };
    const { first, rest } = this.ordered(chains, wanted);
    const checked = this.rows.companyChecks();
    const due = (sweep ? [...first, ...rest] : first).filter(
      (s) => !s.fund && this.listedInUs(s) && this.quoteOf(s) !== null && Date.now() - (checked.get(s.ticker) ?? 0) >= COUNT_DUE_MS,
    );
    if (due.length === 0) return;
    let left = budget;
    this.ciks ??= this.store.getKv<{ at: number; map: Record<string, number> }>(CIKS_KEY);
    if (!this.ciks || Date.now() - this.ciks.at >= CIKS_DUE_MS) {
      left--;
      const tickers = await fetchEdgarTickers(opts);
      if (!tickers) return;
      this.ciks = { at: Date.now(), map: Object.fromEntries(tickers) };
      this.store.setKv(CIKS_KEY, this.ciks);
    }
    for (const share of due.slice(0, COMPANIES_PER_ROUND)) {
      const cik = this.ciks.map[share.ticker.replace(".", "-")];
      if (cik !== undefined && left-- <= 0) return;
      const answer = cik === undefined ? { shares: null } : await fetchSharesOutstanding(cik, opts);
      // Failed: the count known before stays.
      if (!answer) return;
      this.rows.setCompanyShares(share.ticker, answer.shares);
      const quote = this.quoteOf(share);
      if (quote?.priceUsd != null) this.write(share, quote.priceUsd, quote.asOf);
    }
  }
}
