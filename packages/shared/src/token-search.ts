/**
 * Search helpers shared by the server's token catalog and the panel's dev mock, so both find the same tokens for the same
 * words: company names for the tickers of tokenized stocks, and readable names for Binance-Peg tokens.
 */

interface Company {
  /** How people call the company or fund: the group heading in the token picker, and the name of a bStock. */
  name: string;
  /** Other names it goes by. */
  aliases?: readonly string[];
}

/**
 * Underlying tickers of tokenized stocks and ETFs (US listings), with the names people search for. A search for any word of a
 * name finds the ticker's tokens from every issuer. Covers the tokens issuers list most; a ticker missing here is still found
 * by its ticker and by the issuer's own token name.
 */
export const STOCK_COMPANIES: Readonly<Record<string, Company>> = {
  AAPL: { name: "Apple" },
  ABNB: { name: "Airbnb" },
  ADBE: { name: "Adobe" },
  AMAT: { name: "Applied Materials" },
  AMD: { name: "AMD", aliases: ["Advanced Micro Devices"] },
  AMZN: { name: "Amazon" },
  APP: { name: "AppLovin" },
  ARM: { name: "Arm Holdings" },
  ASML: { name: "ASML" },
  AVGO: { name: "Broadcom" },
  BABA: { name: "Alibaba" },
  "BRK.B": { name: "Berkshire Hathaway" },
  COIN: { name: "Coinbase" },
  COST: { name: "Costco" },
  CRCL: { name: "Circle", aliases: ["Circle Internet Group"] },
  CRM: { name: "Salesforce" },
  CRWD: { name: "CrowdStrike" },
  CSCO: { name: "Cisco" },
  DELL: { name: "Dell" },
  DIS: { name: "Disney", aliases: ["Walt Disney"] },
  DJT: { name: "Trump Media", aliases: ["Trump Media & Technology Group"] },
  GEV: { name: "GE Vernova" },
  GME: { name: "GameStop" },
  GOOG: { name: "Alphabet (class C)", aliases: ["Google"] },
  GOOGL: { name: "Alphabet", aliases: ["Google"] },
  GS: { name: "Goldman Sachs" },
  HOOD: { name: "Robinhood" },
  IBIT: { name: "iShares Bitcoin Trust", aliases: ["BlackRock Bitcoin ETF"] },
  IBM: { name: "IBM" },
  INTC: { name: "Intel" },
  JPM: { name: "JPMorgan Chase", aliases: ["JP Morgan"] },
  KO: { name: "Coca-Cola", aliases: ["Coke"] },
  LLY: { name: "Eli Lilly" },
  MA: { name: "Mastercard" },
  MCD: { name: "McDonald's" },
  MELI: { name: "MercadoLibre" },
  META: { name: "Meta Platforms", aliases: ["Facebook"] },
  MRVL: { name: "Marvell" },
  MSFT: { name: "Microsoft" },
  MSTR: { name: "Strategy", aliases: ["MicroStrategy"] },
  MU: { name: "Micron", aliases: ["Micron Technology"] },
  NFLX: { name: "Netflix" },
  NVDA: { name: "NVIDIA" },
  ORCL: { name: "Oracle" },
  PDD: { name: "PDD Holdings", aliases: ["Pinduoduo", "Temu"] },
  PEP: { name: "PepsiCo" },
  PLTR: { name: "Palantir" },
  PYPL: { name: "PayPal" },
  QCOM: { name: "Qualcomm" },
  QQQ: { name: "Invesco QQQ", aliases: ["Nasdaq-100", "Nasdaq 100"] },
  RDDT: { name: "Reddit" },
  RKLB: { name: "Rocket Lab" },
  SHOP: { name: "Shopify" },
  SMCI: { name: "Super Micro Computer", aliases: ["Supermicro"] },
  SNDK: { name: "Sandisk" },
  SPY: { name: "SPDR S&P 500 ETF", aliases: ["S&P 500"] },
  TSLA: { name: "Tesla" },
  TSM: { name: "TSMC", aliases: ["Taiwan Semiconductor"] },
  UBER: { name: "Uber" },
  V: { name: "Visa" },
  WDC: { name: "Western Digital" },
  WMT: { name: "Walmart" },
  XOM: { name: "Exxon Mobil", aliases: ["ExxonMobil"] },
};

/** Lower case, accents and apostrophes dropped, every other run of punctuation a single space: "McDonald's" -> "mcdonalds". */
function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
}

const SEARCH_NAMES: ReadonlyArray<{ ticker: string; names: string[] }> = Object.entries(STOCK_COMPANIES).map(([ticker, c]) => ({
  ticker,
  names: [c.name, ...(c.aliases ?? [])].map(normalize),
}));

/** What a ticker looks like: up to five letters, with an optional share class ("BRK.B"). */
const TICKER = /^[a-z]{1,5}(\.[a-z])?$/i;
/** Shorter searches match too much to stand for a company. */
const MIN_NAME_SEARCH = 3;

/**
 * The underlying tickers a search names: the search itself when it looks like a ticker ("nvda"), and every company with a word
 * of its name starting with it ("nvidia", "micro" for Microsoft, Micron and others). Upper case, without repeats.
 */
export function stockTickersFor(query: string): string[] {
  const out = new Set<string>();
  const raw = query.trim();
  if (TICKER.test(raw)) out.add(raw.toUpperCase());
  const q = normalize(raw);
  if (q.length >= MIN_NAME_SEARCH) {
    for (const { ticker, names } of SEARCH_NAMES) {
      if (names.some((name) => ` ${name}`.includes(` ${q}`))) out.add(ticker);
    }
  }
  return [...out];
}

/** The company or fund behind a ticker, when it is a known one. */
export function stockCompany(ticker: string): string | null {
  return STOCK_COMPANIES[ticker.toUpperCase()]?.name ?? null;
}

/** "Binance-Peg Ethereum Token", "Binance-Pegged Dogecoin" and similar names from BNB Chain token lists. */
const BINANCE_PEG = /^binance[\s-]*peg(?:ged)?\b[\s:-]*/i;

/**
 * A token's name as the panel shows it. Binance-Peg tokens (bridged copies Binance issues on BNB Chain) become
 * "ETH (Binance-Peg)": what the token is first, and that it is the bridged copy. Other names stay as listed.
 */
export function readableTokenName(symbol: string, name: string): string {
  if (!BINANCE_PEG.test(name)) return name;
  const base = symbol.trim() || name.replace(BINANCE_PEG, "").trim();
  return base ? `${base} (Binance-Peg)` : name;
}

/**
 * The letters a token's placeholder icon shows, drawn by the server and by the panel alike: the first two letters or digits
 * of the ticker in upper case ("TSLAx" -> "TS"), "?" when it has none. ASCII only on purpose: nothing a token list says
 * can then reach the markup of the drawn SVG.
 */
export function tickerInitials(ticker: string): string {
  return (
    ticker
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}
