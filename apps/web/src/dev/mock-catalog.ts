/**
 * GET /assets/catalog for the mock: rows that pass the contract, with the addresses and costs read on 2026-12-22 (after US hours)
 * where the research has them; addresses are placeholders. The server's endpoint replaces nothing here: it is only for `vite --mode mock`.
 */
import {
  assetFacets,
  type AssetCatalog,
  type AssetCatalogQuery,
  AssetCatalogRow,
  AssetKind,
  type AssetTheme,
  type ChainKey,
  everyKind,
  keepRows,
  keepTokens,
  type MinBuy,
  searchAssets,
  sortByCost,
  sortByTicker,
  type Token,
  THEMES_OF_KIND,
} from "@diversify/shared";

interface Seed {
  id: string;
  kind: AssetKind;
  theme: AssetTheme | null;
  ticker: string;
  of: string;
  issuer: string;
  chain: ChainKey;
  /** One way, %, without network gas; null: no quote. */
  pct: number | null;
  /** Network gas, USD a buy. */
  gas?: number;
  extra?: Partial<Pick<AssetCatalogRow, "holds" | "leverage" | "instrument" | "fund" | "premiumPct" | "queued" | "position">>;
  perToken?: number;
  closed?: boolean;
  open?: AssetCatalogRow["open"];
}

const etf = (ticker: string, theme: AssetTheme, of: string, pct: number | null, more: Partial<Seed> = {}): Seed => ({
  id: `etf:${ticker}`,
  kind: "etf",
  theme,
  ticker,
  of,
  issuer: "ondo",
  chain: "solana",
  pct,
  ...more,
});

const commodity = (
  id: string,
  theme: AssetTheme,
  ticker: string,
  of: string,
  issuer: string,
  chain: ChainKey,
  pct: number | null,
  more: Partial<Seed> = {},
): Seed => ({
  id: `commodity:${id}`,
  kind: "commodity",
  theme,
  ticker,
  of,
  issuer,
  chain,
  pct,
  ...more,
});

const fund = (holds: AssetCatalogRow["holds"]) => ({ extra: { holds, instrument: "fund" as const, fund: "trust" as const } });
const lever = (leverage: number) => ({ extra: { holds: "derivatives" as const, leverage } });

const stock = (ticker: string, of: string, pct: number, more: Partial<Seed> = {}): Seed => ({
  ...{ id: `stock:${ticker}`, kind: "stock", theme: null, ticker, of, issuer: "xstocks", chain: "solana", pct },
  extra: { fund: null },
  ...more,
});

const SEEDS: Seed[] = [
  stock("MSFT", "Microsoft", 0.09),
  stock("GOOGL", "Alphabet", 0.07),
  stock("AMZN", "Amazon", 0.14),
  stock("META", "Meta Platforms", 0.16),
  etf("SPY", "broad", "S&P 500", 0.02, { issuer: "xstocks" }),
  etf("QQQ", "broad", "Nasdaq 100", 0.03, { issuer: "xstocks" }),
  etf("VTI", "broad", "US total market", 0.21),
  etf("IWM", "broad", "Russell 2000", 0.17),
  etf("SOXX", "tech", "Semiconductors", 0.18),
  etf("DRAM", "tech", "Memory chips", 0.22),
  etf("ITA", "sectors", "Aerospace and defense", 0.19),
  etf("DGRW", "dividends", "US dividend growth", 0.31, { closed: true }),
  etf("SGOV", "bonds", "US Treasury bills", 0.16),
  etf("TLT", "bonds", "20+ year US Treasuries", 0.19, { perToken: 1.0609 }),
  etf("AGG", "bonds", "US bond market", 0.18, { extra: { premiumPct: 1.1 } }),
  etf("EWJ", "regions", "Japan", 0.18),
  etf("EWT", "regions", "Taiwan", 0.56, { issuer: "bstocks", chain: "bsc" }),
  etf("IBIT", "crypto", "Bitcoin fund", 0.18),
  etf("TQQQ", "leveraged", "Nasdaq 100", 0.2, { issuer: "bstocks", chain: "bsc", ...lever(3) }),
  etf("SQQQ", "leveraged", "Nasdaq 100", 0.9, { issuer: "xstocks", ...lever(-3) }),
  commodity("gold:paxos", "gold", "PAXG", "Gold", "paxos", "solana", 0.07, { open: { query: "XAU" } }),
  commodity("gold:tether", "gold", "XAUt", "Gold", "tether", "ethereum", 0.5, { gas: 0.11, open: { query: "XAU" } }),
  commodity("gold:matrixdock", "gold", "XAUm", "Gold", "matrixdock", "bsc", 0.23, { extra: { premiumPct: 0.5 } }),
  commodity("gold:gld", "gold", "GLD", "Gold", "xstocks", "solana", 0.07, fund("physical")),
  commodity("silver:slv", "silver", "SLV", "Silver", "ondo", "solana", 0.21, fund("physical")),
  commodity("platinum:pplt", "platinum", "PPLT", "Platinum", "ondo", "solana", 0.51, { ...fund("physical"), perToken: 10 }),
  commodity("palladium:pall", "palladium", "PALL", "Palladium", "ondo", "solana", 0.38, { ...fund("physical"), perToken: 5 }),
  commodity("copper:cper", "copper", "CPER", "Copper", "ondo", "solana", 0.59, fund("futures")),
  commodity("oil:uso", "oil_gas", "USO", "Oil (WTI)", "ondo", "solana", 0.15, fund("futures")),
  commodity("gas:ung", "oil_gas", "UNG", "Natural gas", "ondo", "solana", 0.21, fund("futures")),
  commodity("uranium:ura", "uranium", "URA", "Uranium", "ondo", "solana", 0.66, fund("miners")),
  commodity("precious:gltr", "commodity_basket", "GLTR", "Precious metals", "ondo", "solana", null, { ...fund("physical"), perToken: 10 }),
];

const ONDO_MIN: MinBuy = {
  usd: 1,
  venue: "jupiter-order",
  reason: "Jupiter's market makers take Ondo orders from $1; a pool route has no minimum",
  source: "GET api.jup.ag/swap/v2/order with a taker",
  measuredAt: "2026-12-22",
};

const MAX_FEE_PCT = 2;
const round = (n: number) => Math.round(n * 10_000) / 10_000;

function toRow(s: Seed, buyUsd: number): AssetCatalogRow {
  const metalToken = s.kind === "commodity" && !s.extra?.instrument;
  const gasPct = s.gas ? (s.gas / buyUsd) * 100 : 0;
  const tooDear = gasPct > MAX_FEE_PCT;
  const why: AssetCatalogRow["why"] = s.closed
    ? { code: "market_closed", usd: null, pct: null, text: "US market closed" }
    : s.pct === null
      ? { code: "not_measured", usd: null, pct: null, text: "Not measured" }
      : tooDear
        ? { code: "network_fee", usd: Math.ceil(((s.gas ?? 0) * 100) / MAX_FEE_PCT), pct: null, text: "Network fee too high" }
        : null;
  const pct = s.pct === null ? null : round(s.pct + gasPct);
  const option = {
    issuer: s.issuer,
    chain: s.chain,
    address: `mock-${s.id}`,
    symbol: metalToken ? s.ticker : `${s.ticker}${s.issuer === "ondo" ? "on" : s.issuer === "bstocks" ? "B" : "x"}`,
    state: why ? (s.pct === null || s.closed ? ("unmeasured" as const) : ("fails" as const)) : ("best" as const),
    costUsd: pct === null ? null : round((pct / 100) * buyUsd),
    costPct: pct,
    minBuy: s.issuer === "ondo" && s.chain === "solana" ? ONDO_MIN : null,
  };
  return {
    id: s.id,
    kind: s.kind,
    theme: s.theme,
    underlying: s.of.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    underlyingName: s.of,
    ticker: s.ticker,
    name: metalToken ? `${s.of} token` : `${s.of} fund`,
    instrument: metalToken ? "token" : "fund",
    fund: metalToken ? null : "etf",
    holds: metalToken ? "physical" : "shares",
    unit: { of: metalToken ? "troy_ounce" : "share", perToken: s.perToken ?? 1 },
    leverage: 1,
    open: s.open ?? { query: s.ticker },
    best: why ? null : option,
    candidate: option,
    why,
    options: 1,
    checkedAt: s.pct === null ? null : "2026-12-22T01:25:00.000Z",
    session: s.pct === null ? null : "closed",
    queued: s.pct === null && !s.closed,
    position: s.pct === null && !s.closed ? 3 : null,
    wait: null,
    premiumPct: null,
    ...s.extra,
  };
}

/** A company is its own name and follows itself. */
const seedRow = (s: Seed, buyUsd: number): AssetCatalogRow => ({ ...toRow(s, buyUsd), ...(s.kind === "stock" && { underlying: s.ticker, name: s.of }) });

/** A row as the finding rules read it: its one option stands for the asset's tokens. */
const findable = (row: AssetCatalogRow) => {
  const o = row.best ?? row.candidate;
  const token = o && ({ ...o, stock: row.kind === "crypto" || !o.issuer ? null : { provider: o.issuer } } as unknown as Token);
  return { ...row, tokens: token ? [token] : [] };
};

/** `listed`: the rows of the coins and shares the mock's own token list has. */
export function mockCatalog(q: AssetCatalogQuery, listed: AssetCatalogRow[] = []): AssetCatalog {
  const rows = [...listed, ...SEEDS.map((s) => seedRow(s, q.buyUsd))].map(findable);
  const all = q.kind ? rows.filter((r) => r.kind === q.kind) : everyKind(AssetKind.options.map((k) => rows.filter((r) => r.kind === k)));
  const picked = all.filter((r) => (q.theme ? r.theme === q.theme : q.q ? true : r.theme !== "leveraged"));
  const found = searchAssets(picked, q.q ?? "", q.underlyings);
  const kept = keepRows(keepTokens(found, q), q);
  const sorted = q.sort === "name" ? sortByTicker(kept, q.desc ?? false) : q.sort === "cost" ? sortByCost(kept, q.desc ?? false) : kept;
  return {
    kind: q.kind ?? null,
    theme: q.theme ?? null,
    buyUsd: q.buyUsd,
    themes: (q.kind ? THEMES_OF_KIND[q.kind] : []).flatMap((theme) => {
      const count = all.filter((r) => r.theme === theme).length;
      return count > 0 ? [{ theme, count }] : [];
    }),
    ...assetFacets(found),
    rows: sorted.slice(q.offset, q.offset + q.limit).map((r) => AssetCatalogRow.parse(r)),
    total: sorted.length,
    session: q.kind === "crypto" ? null : "closed",
    fundsAsOf: q.kind === "crypto" ? null : "2026-12-22",
  };
}

/** A catalog asset the mock's token list doesn't hold, as far as a placement needs it: listed, never measured. */
export function catalogTokens(ticker: string) {
  return SEEDS.filter((s) => (s.kind === "etf" || s.kind === "stock") && s.ticker === ticker).map((s) => ({
    chain: s.chain,
    address: `mock-${s.id}`,
    symbol: toRow(s, 5).candidate?.symbol ?? s.ticker,
    name: s.of,
    assetClass: "stock",
    stock: { provider: s.issuer, ticker: s.ticker, isin: null, halted: false, referencePriceUsd: 100 },
    market: null,
  }));
}
