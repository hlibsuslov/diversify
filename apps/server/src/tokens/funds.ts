import { classifyListing, FUNDS_AS_OF, fundOf, type FundInfo, listingHold, type Token } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../engine/events.ts";
import { cleanText, getText } from "./providers/http.ts";
import { SourceTries } from "./source-health.ts";

/**
 * Which stock tokens are funds, from Nasdaq Trader's directory of every US-listed security (its ETF column; free, about 1 MB, written
 * every night). The rules for a line are shared/funds.ts. The last file that passed the checks is kept, so a failed, cut or odd
 * download changes nothing: a fund read as a company, or the other way round, would move across the whole panel.
 */
export const FUND_DIRECTORY_URL = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt";
const DIRECTORY_KEY = "funds.directory";
const TRIED_KEY = "funds.triedAt";
export const FUNDS_TTL_MS = 24 * 3_600_000;
export const FUNDS_RETRY_MS = 6 * 3_600_000;
const HEADER = "Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|";
/** 13,308 securities and 5,886 funds on 2026-12-22: a file far under that is cut or something else. */
const MIN_LINES = 10_000;
const MIN_FUNDS = 4_000;
/** A new file with fewer lines or funds than this part of the last good one is refused. */
const MIN_KEPT = 0.9;
/** Catalog tickers that may change between company and fund in one day; real changes come one or two at a time. */
const MAX_FLIPS = 5;

export interface DirectoryLine {
  ticker: string;
  name: string;
  etf: boolean;
}

/** The file's lines, or null when it isn't the whole directory: a wrong header, or no closing "File Creation Time" line. */
export function parseDirectory(text: string): DirectoryLine[] | null {
  const lines = text.split(/\r?\n/).filter((l) => l !== "");
  if (!lines[0]?.startsWith(HEADER) || !lines.at(-1)?.startsWith("File Creation Time:")) return null;
  const out: DirectoryLine[] = [];
  for (const line of lines.slice(1, -1)) {
    const f = line.split("|");
    const [, ticker = "", name = "", , , etf = "", , test = ""] = f;
    if (f.length < 12 || !/^[A-Z][A-Z.$]{0,13}$/.test(ticker) || test !== "N" || (etf !== "Y" && etf !== "N")) continue;
    out.push({ ticker, name: cleanText(name, 200).replace(/\s+/g, " "), etf: etf === "Y" });
  }
  return out;
}

/** What is kept of a good file: its size, and each fund as the rules read it. */
interface Directory {
  at: string;
  lines: number;
  funds: Record<string, FundInfo>;
}

export class FundDirectory {
  private store: Store;
  private bus: EventBus;
  private readonly tries: SourceTries;

  constructor(store: Store, bus: EventBus) {
    this.tries = new SourceTries(store);
    this.store = store;
    this.bus = bus;
  }

  /** The date of the data the funds are told by now. */
  asOf(): string {
    return this.store.getKv<Directory>(DIRECTORY_KEY)?.at ?? FUNDS_AS_OF;
  }

  /** When a good file was last read; null: never, the built-in list is used. */
  readAt(): string | null {
    return this.store.getKv<Directory>(DIRECTORY_KEY)?.at ?? null;
  }

  /** Downloads the directory when the last good one is a day old. Never throws. */
  async refresh(): Promise<void> {
    const age = (at: string | null | undefined) => (at ? Date.now() - Date.parse(at) : Number.POSITIVE_INFINITY);
    const last = this.store.getKv<Directory>(DIRECTORY_KEY);
    if (age(last?.at) < FUNDS_TTL_MS || age(this.store.getKv<string>(TRIED_KEY)) < FUNDS_RETRY_MS) return;
    this.store.setKv(TRIED_KEY, new Date().toISOString());
    const res = await getText(FUND_DIRECTORY_URL, "nasdaqtrader", 60_000);
    const refused = res.ok ? this.accept(res.data, last) : res.error;
    if (refused) this.tries.failed("funds", refused);
    else this.tries.good("funds");
    if (refused) this.bus.log("warn", "tokens.funds", `Fund directory not updated, keeping the one of ${this.asOf()}: ${refused}`);
  }

  /** Takes a downloaded file, or says why it is refused; a refused one changes nothing. */
  accept(text: string, last: Directory | null = this.store.getKv<Directory>(DIRECTORY_KEY)): string | null {
    const lines = parseDirectory(text);
    if (!lines) return "it is cut or not the directory";
    const funds: Record<string, FundInfo> = {};
    const companies = new Set<string>();
    let etfs = 0;
    for (const line of lines) {
      if (line.etf) etfs++;
      const fund = classifyListing(line);
      if (fund) funds[line.ticker] = fund;
      else companies.add(line.ticker);
    }
    const before = last ? Object.keys(last.funds).length : 0;
    if (lines.length < Math.max(MIN_LINES, (last?.lines ?? 0) * MIN_KEPT) || etfs < Math.max(MIN_FUNDS, before * MIN_KEPT))
      return `it has only ${lines.length} securities and ${etfs} funds`;
    // Judged against what the tokens read as now; one never classified has nothing to flip from.
    const flips = new Set(
      this.tokens()
        .filter((t) => (fundOf(t) !== null ? companies.has(tickerOf(t)) : t.stock!.fund === null && Object.hasOwn(funds, tickerOf(t))))
        .map(tickerOf),
    );
    if (flips.size > MAX_FLIPS) return `it would turn ${flips.size} known tickers from company to fund or back (${[...flips].slice(0, 8).join(", ")})`;
    this.store.setKv(DIRECTORY_KEY, { at: new Date().toISOString(), lines: lines.length, funds } satisfies Directory);
    this.classify(companies);
    return null;
  }

  /**
   * Stamps each US share's token with what the last good directory says. A ticker the file doesn't have keeps what it was, and so does
   * one not known to be a company: `companies` is only at hand when the file has just been read.
   */
  classify(companies?: ReadonlySet<string>): void {
    const funds = this.store.getKv<Directory>(DIRECTORY_KEY)?.funds;
    if (!funds) return;
    this.store.transaction(() => {
      for (const t of this.tokens()) {
        const ticker = tickerOf(t);
        const next = Object.hasOwn(funds, ticker) ? funds[ticker]! : companies?.has(ticker) ? null : undefined;
        if (next === undefined || JSON.stringify(next) === JSON.stringify(t.stock!.fund)) continue;
        this.store.setTokenStock(t.chain, t.address, { ...t.stock!, fund: next });
      }
    });
  }

  /** Stock tokens the directory can speak of: US shares, by a ticker that is not the issuer's own portfolio. */
  private tokens(): Token[] {
    return this.store.stockTokens().filter((t) => listingHold(t) === null && fundOf(t)?.type !== "portfolio");
  }
}

const tickerOf = (t: Token) => t.stock!.ticker.toUpperCase();
