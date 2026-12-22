import { z } from "zod";
import { getJson, type ProviderOptions } from "./http.ts";

/**
 * SEC EDGAR, for a company's shares outstanding (market cap = shares × the share's price). Public and keyless. Fair access
 * (sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data, read 2026-12-19): at most 10 requests a second, and a
 * User-Agent that names a contact. That is the operator's to give (DIVERSIFY_SEC_CONTACT) and is sent exactly as given, with nothing
 * about this installation added; without one these functions are never called (market/shares.ts).
 */
export interface EdgarOptions extends ProviderOptions {
  contact: string;
}

export interface SharesOutstanding {
  shares: number;
  /** The date the count is as of (the cover page's date), ISO. */
  asOf: string;
}

const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const CONCEPT_URL = "https://data.sec.gov/api/xbrl/companyconcept";
const DEFAULT_TIMEOUT_MS = 15_000;
/** company_tickers.json is ~0.8 MB (2026-12-19); one company's concept file a few kB. */
const TICKERS_MAX_BYTES = 4_000_000;
const CONCEPT_MAX_BYTES = 2_000_000;
/** Annual and quarterly reports of domestic filers. A 20-F or 40-F counts ordinary shares, and an ADR's price is for several of them. */
const FORMS = /^10-[KQ]T?(\/A)?$/;
/** Quarterly reports leave no gap longer than this; an older count is from before a change (a second share class, a delisting). */
const MAX_AGE_MS = 200 * 86_400_000;

const TickerList = z.record(z.string(), z.unknown());
const TickerRow = z.object({ cik_str: z.number().int().positive(), ticker: z.string() });
const ShareCount = z.object({ end: z.string(), val: z.number(), filed: z.string().optional(), form: z.string().nullish() });
const Concept = z.object({ units: z.object({ shares: z.array(z.unknown()) }) });

const extra = (contact: string, maxBytes: number) => ({ headers: { "user-agent": contact.replace(/[^\x20-\x7e]/g, "") }, maxBytes });

/**
 * Ticker → CIK from the SEC's own list, class tickers as listed there (BRK-B). Only a company's first ticker: the list goes by market
 * value, and the ones after it are its preferred shares, warrants and units, whose price says nothing about the company (STRK is not
 * MSTR). Null on failure, reported through `onError`.
 */
export async function fetchEdgarTickers(opts: EdgarOptions): Promise<Map<string, number> | null> {
  const res = await getJson(TICKERS_URL, TickerList, "sec-tickers", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, extra(opts.contact, TICKERS_MAX_BYTES));
  if (!res.ok) {
    opts.onError?.(res.error);
    return null;
  }
  const out = new Map<string, number>();
  const seen = new Set<number>();
  for (const raw of Object.values(res.data)) {
    const row = TickerRow.safeParse(raw);
    if (!row.success || seen.has(row.data.cik_str)) continue;
    seen.add(row.data.cik_str);
    const ticker = row.data.ticker.toUpperCase();
    if (!out.has(ticker)) out.set(ticker, row.data.cik_str);
  }
  return out;
}

/**
 * The shares outstanding a company gave on its latest report's cover page (dei:EntityCommonStockSharesOutstanding). `shares: null`: it
 * reports none this way (several share classes are counted apart and are not in this answer; a fund files none). Null: the request
 * failed (reported through `onError`).
 */
export async function fetchSharesOutstanding(cik: number, opts: EdgarOptions): Promise<{ shares: SharesOutstanding | null } | null> {
  const url = `${CONCEPT_URL}/CIK${String(cik).padStart(10, "0")}/dei/EntityCommonStockSharesOutstanding.json`;
  const res = await getJson(url, Concept, "sec-shares", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, extra(opts.contact, CONCEPT_MAX_BYTES));
  if (res.ok) return { shares: latestShares(res.data.units.shares, Date.now()) };
  // The company has no such fact: an answer, not a failure.
  if (res.status === 404) return { shares: null };
  opts.onError?.(res.error);
  return null;
}

/** The newest usable count: the latest date, then the latest filing. Pure; malformed, undated, foreign and old rows are left out. */
export function latestShares(rows: readonly unknown[], now: number): SharesOutstanding | null {
  let best: z.infer<typeof ShareCount> | null = null;
  for (const raw of rows) {
    const row = ShareCount.safeParse(raw);
    if (!row.success || !(row.data.val > 0) || !FORMS.test(row.data.form ?? "")) continue;
    const at = Date.parse(row.data.end);
    if (!(at <= now && now - at <= MAX_AGE_MS)) continue;
    if (!best || row.data.end > best.end || (row.data.end === best.end && (row.data.filed ?? "") > (best.filed ?? ""))) best = row.data;
  }
  return best ? { shares: best.val, asOf: new Date(Date.parse(best.end)).toISOString() } : null;
}
