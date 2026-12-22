import { z } from "zod";
import type { AssetHolds, AssetTheme } from "./asset-catalog.ts";
import { FUND_ROWS } from "./funds-snapshot.ts";

/**
 * Funds among the tokenized shares: which tickers are ETFs, trusts, notes or closed-end funds, what they follow and what they hold.
 * The server reads Nasdaq Trader's directory once a day and stamps each stock token with what it says (tokens/funds.ts); this file has
 * the rules for a name, the names of what funds follow, and a snapshot of the funds issuers tokenize for a start without the network.
 */

export const FundType = z.enum(["etf", "trust", "etn", "closed_end", "portfolio"]);
export type FundType = z.infer<typeof FundType>;

export interface Underlying {
  /** In English. */
  name: string;
  /** Where a fund of it is filed under ETFs, and under metals and commodities if it belongs there too. */
  etf: AssetTheme;
  commodity?: AssetTheme;
  holds: z.infer<typeof AssetHolds>;
}

/**
 * What a token or fund follows, by key. A miners' fund is a different underlying from the metal: it holds companies, and moves with
 * their results as well as with the price.
 */
export const UNDERLYINGS = {
  gold: { name: "Gold", etf: "commodities", commodity: "gold", holds: "physical" },
  gold_miners: { name: "Gold miners", etf: "commodities", commodity: "gold", holds: "miners" },
  silver: { name: "Silver", etf: "commodities", commodity: "silver", holds: "physical" },
  silver_miners: { name: "Silver miners", etf: "commodities", commodity: "silver", holds: "miners" },
  platinum: { name: "Platinum", etf: "commodities", commodity: "platinum", holds: "physical" },
  palladium: { name: "Palladium", etf: "commodities", commodity: "palladium", holds: "physical" },
  precious_metals: { name: "Precious metals", etf: "commodities", commodity: "commodity_basket", holds: "physical" },
  copper: { name: "Copper", etf: "commodities", commodity: "copper", holds: "futures" },
  copper_miners: { name: "Copper miners", etf: "commodities", commodity: "copper", holds: "miners" },
  oil: { name: "Crude oil", etf: "commodities", commodity: "oil_gas", holds: "futures" },
  natural_gas: { name: "Natural gas", etf: "commodities", commodity: "oil_gas", holds: "futures" },
  uranium_miners: { name: "Uranium and nuclear companies", etf: "commodities", commodity: "uranium", holds: "miners" },
  commodity_basket: { name: "Commodity basket", etf: "commodities", commodity: "commodity_basket", holds: "futures" },
  nickel_miners: { name: "Nickel miners", etf: "sectors", holds: "miners" },
  rare_earths: { name: "Rare earth and strategic metal miners", etf: "sectors", holds: "miners" },
  lithium_battery: { name: "Lithium and batteries", etf: "sectors", holds: "shares" },
  freight: { name: "Tanker freight rates", etf: "other", holds: "futures" },
  bitcoin: { name: "Bitcoin", etf: "crypto", holds: "physical" },
  ethereum: { name: "Ether", etf: "crypto", holds: "physical" },
  solana: { name: "Solana", etf: "crypto", holds: "physical" },
  bitcoin_futures: { name: "Bitcoin futures", etf: "crypto", holds: "futures" },
  bitcoin_income: { name: "Bitcoin with sold options", etf: "crypto", holds: "derivatives" },
  equity_bitcoin: { name: "US shares and Bitcoin", etf: "crypto", holds: "shares" },
  blockchain: { name: "Blockchain companies", etf: "crypto", holds: "shares" },
  us_tbills: { name: "US Treasury bills and cash-like bonds", etf: "bonds", holds: "bonds" },
  us_treasuries: { name: "US Treasuries", etf: "bonds", holds: "bonds" },
  us_treasuries_floating: { name: "Floating-rate US Treasuries", etf: "bonds", holds: "bonds" },
  us_tips: { name: "Inflation-linked US Treasuries", etf: "bonds", holds: "bonds" },
  high_yield: { name: "High-yield corporate bonds", etf: "bonds", holds: "bonds" },
  investment_grade: { name: "Investment-grade bonds", etf: "bonds", holds: "bonds" },
  loans: { name: "Corporate loans and CLOs", etf: "bonds", holds: "bonds" },
  em_bonds: { name: "Emerging-market bonds", etf: "bonds", holds: "bonds" },
  global_bonds: { name: "Government bonds outside the US", etf: "bonds", holds: "bonds" },
  sp500: { name: "S&P 500", etf: "broad", holds: "shares" },
  us_market: { name: "US market", etf: "broad", holds: "shares" },
  nasdaq_100: { name: "Nasdaq 100", etf: "broad", holds: "shares" },
  dow_30: { name: "Dow Jones Industrial Average", etf: "broad", holds: "shares" },
  us_small_mid: { name: "US small and mid caps", etf: "broad", holds: "shares" },
  us_growth: { name: "US growth", etf: "broad", holds: "shares" },
  us_value: { name: "US value", etf: "broad", holds: "shares" },
  world: { name: "World", etf: "broad", holds: "shares" },
  semiconductors: { name: "Semiconductors", etf: "tech", holds: "shares" },
  ai_robotics: { name: "AI and robotics", etf: "tech", holds: "shares" },
  technology: { name: "Technology", etf: "tech", holds: "shares" },
  cybersecurity: { name: "Cybersecurity", etf: "tech", holds: "shares" },
  quantum: { name: "Quantum computing", etf: "tech", holds: "shares" },
  innovation: { name: "Innovation", etf: "tech", holds: "shares" },
  space: { name: "Space", etf: "sectors", holds: "shares" },
  defense: { name: "Defense", etf: "sectors", holds: "shares" },
  biotech: { name: "Biotech", etf: "sectors", holds: "shares" },
  healthcare: { name: "Health care", etf: "sectors", holds: "shares" },
  energy: { name: "Energy companies", etf: "sectors", holds: "shares" },
  financials: { name: "Financials", etf: "sectors", holds: "shares" },
  industrials: { name: "Industrials", etf: "sectors", holds: "shares" },
  materials: { name: "Materials", etf: "sectors", holds: "shares" },
  utilities: { name: "Utilities", etf: "sectors", holds: "shares" },
  consumer: { name: "Consumer", etf: "sectors", holds: "shares" },
  communication: { name: "Communication", etf: "sectors", holds: "shares" },
  real_estate: { name: "Real estate", etf: "sectors", holds: "shares" },
  infrastructure: { name: "Infrastructure", etf: "sectors", holds: "shares" },
  agribusiness: { name: "Agribusiness", etf: "sectors", holds: "shares" },
  us_dividends: { name: "US dividend payers", etf: "dividends", holds: "shares" },
  covered_call: { name: "Index with sold options", etf: "dividends", holds: "derivatives" },
  emerging_markets: { name: "Emerging markets", etf: "regions", holds: "shares" },
  developed_ex_us: { name: "Developed markets outside the US", etf: "regions", holds: "shares" },
  europe: { name: "Europe", etf: "regions", holds: "shares" },
  argentina: { name: "Argentina", etf: "regions", holds: "shares" },
  brazil: { name: "Brazil", etf: "regions", holds: "shares" },
  chile: { name: "Chile", etf: "regions", holds: "shares" },
  china: { name: "China", etf: "regions", holds: "shares" },
  france: { name: "France", etf: "regions", holds: "shares" },
  germany: { name: "Germany", etf: "regions", holds: "shares" },
  india: { name: "India", etf: "regions", holds: "shares" },
  japan: { name: "Japan", etf: "regions", holds: "shares" },
  south_korea: { name: "South Korea", etf: "regions", holds: "shares" },
  taiwan: { name: "Taiwan", etf: "regions", holds: "shares" },
  united_kingdom: { name: "United Kingdom", etf: "regions", holds: "shares" },
  single_stock: { name: "One company's share", etf: "other", holds: "derivatives" },
  volatility: { name: "Volatility (VIX futures)", etf: "other", holds: "futures" },
  buffered: { name: "S&P 500 with a floor and a cap", etf: "other", holds: "derivatives" },
  alternatives: { name: "Alternative strategies", etf: "other", holds: "derivatives" },
  private_companies: { name: "Private companies", etf: "other", holds: "shares" },
  issuer_portfolio: { name: "The issuer's own portfolio", etf: "other", holds: "shares" },
  other: { name: "Other", etf: "other", holds: "shares" },
} as const satisfies Record<string, Underlying>;
export type UnderlyingKey = keyof typeof UNDERLYINGS;

/** What a stock token's fund is, as the directory and the rules say; stamped on the token by the server. */
export const FundInfo = z.object({
  name: z.string(),
  type: FundType,
  /** Times the underlying's daily move: 1, 2, -3. */
  leverage: z.number(),
  /** A key of UNDERLYINGS; one this version doesn't know reads as "other". */
  underlying: z.string(),
});
export type FundInfo = z.infer<typeof FundInfo>;

export const underlyingOf = (key: string): Underlying => (Object.hasOwn(UNDERLYINGS, key) ? UNDERLYINGS[key as UnderlyingKey] : UNDERLYINGS.other);

/** The names say what a fund follows; the first rule that matches wins, so the narrow ones come first. */
const NAME_RULES: readonly (readonly [UnderlyingKey, RegExp])[] = [
  ["volatility", /\bVIX\b/i],
  ["gold_miners", /gold miners/i],
  ["silver_miners", /silver miners/i],
  ["copper_miners", /copper miners/i],
  ["nickel_miners", /nickel miners/i],
  ["precious_metals", /precious metals/i],
  ["rare_earths", /rare earth/i],
  ["uranium_miners", /uranium|nuclear/i],
  ["gold", /\bgold (etf|trust|shares)\b|physical gold/i],
  ["silver", /\bsilver (etf|trust|shares)\b|physical silver/i],
  ["platinum", /platinum/i],
  ["palladium", /palladium/i],
  ["copper", /copper/i],
  ["natural_gas", /natural gas fund/i],
  ["oil", /united states (brent )?oil fund/i],
  ["commodity_basket", /commodity/i],
  ["bitcoin_income", /bitcoin .*(income|covered call)/i],
  ["equity_bitcoin", /equity bitcoin/i],
  ["bitcoin_futures", /bitcoin.*(futures|strategy)/i],
  ["bitcoin", /bitcoin/i],
  ["ethereum", /ethereum|\bether\b/i],
  ["solana", /solana/i],
  ["blockchain", /blockchain/i],
  ["buffered", /defined protection|buffer/i],
  ["covered_call", /covered call|premium income/i],
  ["loans", /\bCLO\b|senior loan|floating rate loan/i],
  ["us_tips", /\bTIPS\b/],
  ["us_treasuries_floating", /floating rate treasury|treasury floating/i],
  ["us_tbills", /t-bill|0-3 month|1-3 month|short term treasury|ultra[- ]?short (term|income|bond|maturity|duration)/i],
  ["us_treasuries", /treasury/i],
  ["high_yield", /high yield/i],
  ["em_bonds", /(emerging|\bEM\b).*bond/i],
  ["global_bonds", /(global|international) .*bond/i],
  ["investment_grade", /\bbond\b/i],
  ["real_estate", /real estate|\bREIT\b/i],
  ["semiconductors", /semiconductor/i],
  ["cybersecurity", /cybersecurity/i],
  ["quantum", /quantum/i],
  ["defense", /defense/i],
  ["ai_robotics", /robotics|artificial intelligence|\bA\.?I\.?\b/],
  ["biotech", /biotech/i],
  ["healthcare", /health ?care/i],
  ["infrastructure", /infrastructure/i],
  ["south_korea", /korea/i],
  ["japan", /japan/i],
  ["brazil", /brazil/i],
  ["taiwan", /taiwan/i],
  ["china", /china/i],
  ["india", /\bindia\b/i],
  ["germany", /germany/i],
  ["france", /france/i],
  ["united_kingdom", /united kingdom/i],
  ["emerging_markets", /emerging/i],
  ["europe", /europe/i],
  ["technology", /technology|software/i],
  ["energy", /energy/i],
  ["developed_ex_us", /EAFE|international|ex[- ]US/i],
  ["world", /total world/i],
  ["nasdaq_100", /\bQQQ\b|nasdaq[- ]100/i],
  ["us_dividends", /dividend/i],
  ["us_small_mid", /small[- ]?cap|mid[- ]?cap|russell 2000/i],
  ["us_growth", /growth/i],
  ["us_value", /value/i],
  ["sp500", /s&p 500/i],
  ["us_market", /total (u\.?s\.? )?stock market/i],
];

/** Times the daily move, from the name: "Bull 3X", "2x Short", "UltraPro Short", "UltraShort". "Short term" and the like are maturities. */
function leverageOf(name: string): number {
  const n = name.replace(/(ultra[- ]?)?short[- ](term|duration|maturity|income|bond|treasury|treasuries)/gi, "");
  if (/^proshares ultrashort\b/i.test(n)) return -2;
  const times = /ultrapro/i.test(n)
    ? 3
    : /\bultra vix\b/i.test(n)
      ? 1.5
      : /^proshares ultra\b/i.test(n)
        ? 2
        : Number(n.match(/\b([1-9](?:\.\d+)?)\s?x\b/i)?.[1] ?? 1);
  return /\b(short|bear|inverse)\b/i.test(n) ? -times : times;
}

/** Closed-end funds the directory lists as ordinary shares (ETF = N), each read by hand on 2026-12-22. */
const CLOSED_END: ReadonlySet<string> = new Set(["BOT", "VCX"]);

const SNAPSHOT: ReadonlyMap<string, FundInfo> = new Map(
  FUND_ROWS.map(([ticker, name, type, leverage, underlying]) => [ticker, { name, type, leverage, underlying }]),
);

/** The issuer's own portfolios (Ondo) are not listed anywhere: they are known by the snapshot only. */
const isPortfolio = (ticker: string, provider: string) => provider === "ondo" && SNAPSHOT.get(ticker)?.type === "portfolio";

/** What a directory line says a ticker is: a fund, or null for a company's share. */
export function classifyListing(line: { ticker: string; name: string; etf: boolean }): FundInfo | null {
  const ticker = line.ticker.toUpperCase();
  const note = /\bETNs?\b/.test(line.name);
  const closedEnd = CLOSED_END.has(ticker);
  if (!line.etf && !note && !closedEnd) return null;
  // What a known fund follows was read by hand; its name, type and leverage follow the directory.
  const known = SNAPSHOT.get(ticker);
  const leverage = leverageOf(line.name);
  const byName = NAME_RULES.find(([, re]) => re.test(line.name))?.[0] ?? "other";
  const underlying = known && known.type !== "portfolio" && known.leverage === leverage ? known.underlying : byName;
  const physical = underlyingOf(underlying).holds === "physical" && leverage === 1;
  return { name: line.name, type: note ? "etn" : closedEnd ? "closed_end" : physical ? "trust" : "etf", leverage, underlying };
}

/**
 * The fund a stock token stands for, or null for a company's share: what the server stamped, else the snapshot. A share listed outside
 * the US is not looked up: its ticker names another fund there (SHLD is a defense ETF in New York and another one in Frankfurt).
 */
export function fundOf(t: {
  stock: { provider?: string; ticker: string; fund?: FundInfo | null; listing?: { country: string | null } | null } | null;
}): FundInfo | null {
  const s = t.stock;
  if (!s) return null;
  const ticker = s.ticker.toUpperCase();
  if (isPortfolio(ticker, s.provider ?? "")) return SNAPSHOT.get(ticker)!;
  if (s.listing && s.listing.country !== "US") return null;
  if (s.fund !== undefined) return s.fund;
  const known = SNAPSHOT.get(ticker);
  return known && known.type !== "portfolio" ? known : null;
}

export const FUND_TICKERS: ReadonlySet<string> = new Set(SNAPSHOT.keys());
