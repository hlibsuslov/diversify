import type { Token } from "./api.ts";
import { type AssetCatalogOption, type AssetCatalogRow, type AssetTheme, THEMES_OF_KIND } from "./asset-catalog.ts";
import { CHAIN_STABLES, type ChainKey, normalizeAsset } from "./chains.ts";
import { fundOf, type Underlying, underlyingOf } from "./funds.ts";
import { isLookalike } from "./lookalikes.ts";
import { type AssetKind, assetKindOf, COMMODITY_TOKENS, commodityToken, type PlacementOption } from "./placement.ts";
import { listingHold, sameShare, shareTicker } from "./share-identity.ts";
import { STOCK_MARKET_CAP_RANK } from "./token-rank.ts";
import { stockCompany } from "./token-search.ts";

/**
 * The catalog's assets out of its tokens (docs/adr/0012-asset-catalog.md): which tokens make one row, what the row follows and where
 * it is filed. Pure, and says nothing about buying: which of a row's tokens is best is rankPlacements' answer (engine/asset-catalog.ts).
 */

type Described = Pick<
  AssetCatalogRow,
  "id" | "kind" | "theme" | "underlying" | "underlyingName" | "ticker" | "name" | "instrument" | "fund" | "holds" | "leverage" | "open"
>;
export interface CatalogAsset extends Described {
  unitOf: AssetCatalogRow["unit"]["of"];
  tokens: Token[];
}

/** The keys of COMMODITY_TOKENS' underlyings among the funds' (UNDERLYINGS). */
const METAL_KEY: Readonly<Record<string, string>> = { XAU: "gold" };

/** "Apple xStock", "Apple (Ondo Tokenized)", "Apple (bStocks)", "Apple (Backpack Securities)" → "Apple". */
const shareName = (name: string) => name.replace(/\s*(xStock|\((Ondo Tokenized|bStocks|Backpack Securities)[^)]*\))\s*$/i, "").trim() || name;

/** The shares of the catalog, each with every issuer's token of it. By index: comparing each token with every share is millions of steps. */
function shares(tokens: readonly Token[]): Token[][] {
  const groups: Token[][] = [];
  const byKey = new Map<string, Token[]>();
  for (const t of tokens) {
    if (!t.stock) continue;
    const keys = [...(t.stock.underlyingIsin ? [`isin ${t.stock.underlyingIsin}`] : []), `ticker ${shareTicker(t)}`];
    let group = keys.map((k) => byKey.get(k)).find((g) => g !== undefined && sameShare(g[0]!, t));
    if (!group) {
      group = [];
      groups.push(group);
    }
    group.push(t);
    for (const k of keys) if (!byKey.has(k)) byKey.set(k, group);
  }
  return groups;
}

const depth = (a: CatalogAsset) => Math.max(0, ...a.tokens.map((t) => t.market?.poolsUsd ?? t.market?.liquidityUsd ?? 0));
/** What the issuer halted, or a listing holds back, goes last: it is shown with its reason, not in the way. */
const idle = (a: CatalogAsset) => a.tokens.every((t) => t.stock && (t.stock.halted || listingHold(t) !== null));

function shareAsset(group: Token[]): { asset: CatalogAsset; follows: Underlying | null } {
  // The token whose fund is known speaks for the rest (one issuer's may not be classified yet).
  const first = group.find((t) => fundOf(t)) ?? group[0]!;
  const fund = fundOf(first);
  const ticker = shareTicker(first);
  const follows = fund ? underlyingOf(fund.underlying) : null;
  const common = { ticker, open: { chain: first.chain, token: first.address }, unitOf: "share" as const, tokens: group };
  if (!fund || !follows) {
    const name = stockCompany(ticker) ?? shareName(first.name);
    const row = { id: `stock:${ticker}`, kind: "stock" as const, theme: null, underlying: ticker, underlyingName: name, name };
    return { asset: { ...row, ...common, instrument: "share", fund: null, holds: null, leverage: 1 }, follows };
  }
  const asset: CatalogAsset = {
    id: `etf:${ticker}`,
    kind: "etf",
    theme: fund.leverage === 1 ? follows.etf : "leveraged",
    underlying: fund.underlying,
    underlyingName: follows.name,
    name: fund.name,
    instrument: "fund",
    fund: fund.type,
    holds: fund.leverage === 1 ? follows.holds : "derivatives",
    leverage: fund.leverage,
    ...common,
  };
  return { asset, follows };
}

/** A metal's tokens, one asset per issuer: an ounce at Paxos is another issuer's promise than an ounce at Tether. */
function metals(tokens: readonly Token[]): CatalogAsset[] {
  const issuers = new Map<string, CatalogAsset>();
  for (const pin of COMMODITY_TOKENS) {
    const token = tokens.find((t) => commodityToken(t.chain, t.address) === pin);
    if (!token) continue;
    const key = METAL_KEY[pin.underlying] ?? pin.underlying.toLowerCase();
    const id = `commodity:${key}:${pin.issuer}`;
    const known = issuers.get(id);
    if (known) {
      known.tokens.push(token);
      continue;
    }
    const follows = underlyingOf(key);
    issuers.set(id, {
      id,
      kind: "commodity",
      theme: follows.commodity ?? null,
      underlying: key,
      underlyingName: follows.name,
      ticker: pin.symbol,
      name: pin.name,
      instrument: "token",
      fund: null,
      holds: "physical",
      unitOf: "troy_ounce",
      leverage: 1,
      open: { chain: pin.chain, token: pin.address },
      tokens: [token],
    });
  }
  return [...issuers.values()];
}

const isStable = (t: Token) => CHAIN_STABLES[t.chain].some((s) => s.address.toLowerCase() === t.address.toLowerCase());

/** Ranked coins (CoinGecko matched them to this very contract), one asset per CoinGecko id. */
function coins(tokens: readonly Token[]): CatalogAsset[] {
  const byId = new Map<string, Token[]>();
  for (const t of tokens) {
    if (t.assetClass !== "crypto" || !t.coingeckoId || t.rank === null || isStable(t) || assetKindOf(t) !== "crypto") continue;
    byId.set(t.coingeckoId, [...(byId.get(t.coingeckoId) ?? []), t]);
  }
  return [...byId.entries()]
    .map(([id, group]) => group.sort((a, b) => a.rank! - b.rank!) && { id, group, first: group[0]! })
    .sort((a, b) => a.first.rank! - b.first.rank!)
    .map(({ id, group, first }) => ({
      id: `crypto:${id}`,
      kind: "crypto" as const,
      theme: null,
      underlying: first.symbol,
      underlyingName: first.name,
      ticker: first.symbol,
      name: first.name,
      instrument: "coin" as const,
      fund: null,
      holds: null,
      unitOf: "coin" as const,
      leverage: 1,
      open: { chain: first.chain, token: first.address },
      tokens: group,
    }));
}

/** Metal itself, then funds that store it, then futures, then miners: the closer to the metal, the higher. */
const HOLDS_ORDER = ["physical", "futures", "miners"];

/** Every asset of a kind, in the order a client lists them. */
export function catalogAssets(kind: AssetKind, all: readonly Token[]): CatalogAsset[] {
  const tokens = all.filter((t) => !isLookalike(t.chain, t.address));
  if (kind === "crypto") return coins(tokens);
  const funds = shares(tokens).map(shareAsset);
  // Once per asset, not per comparison: a sort of 2,000 assets asks 20,000 times.
  const size = new Map(funds.map(({ asset }) => [asset.ticker, { idle: Number(idle(asset)), depth: depth(asset) }]));
  const bySize = (a: CatalogAsset, b: CatalogAsset) => {
    const [x, y] = [size.get(a.ticker), size.get(b.ticker)];
    return (x?.idle ?? 0) - (y?.idle ?? 0) || (y?.depth ?? depth(b)) - (x?.depth ?? depth(a)) || (a.id < b.id ? -1 : 1);
  };
  if (kind === "commodity") {
    const themeAt = (a: CatalogAsset) => THEMES_OF_KIND.commodity.indexOf(a.theme as AssetTheme);
    const held = (a: CatalogAsset) => HOLDS_ORDER.indexOf(a.holds ?? "");
    const inMetals = funds.flatMap(({ asset, follows }) =>
      follows?.commodity && asset.leverage === 1
        ? [{ ...asset, id: `commodity:${asset.underlying}:${asset.ticker}`, kind: "commodity" as const, theme: follows.commodity }]
        : [],
    );
    return [...metals(tokens), ...inMetals].sort(
      (a, b) => themeAt(a) - themeAt(b) || Number(b.instrument === "token") - Number(a.instrument === "token") || held(a) - held(b) || bySize(a, b),
    );
  }
  const own = funds.map(({ asset }) => asset).filter((a) => a.kind === kind);
  if (kind === "etf") return own.sort(bySize);
  const rank = (a: CatalogAsset) => STOCK_MARKET_CAP_RANK[a.ticker] ?? Number.POSITIVE_INFINITY;
  return own.sort((a, b) => size.get(a.ticker)!.idle - size.get(b.ticker)!.idle || (rank(a) === rank(b) ? 0 : rank(a) - rank(b)) || bySize(a, b));
}

/** Without a theme everything but leveraged and inverse funds: they are found only by asking for them. */
export const inTheme = (a: Pick<CatalogAsset, "theme">, theme: AssetTheme | undefined): boolean => (theme ? a.theme === theme : a.theme !== "leveraged");

/**
 * How many ounces, shares or coins one token is; null when the issuer's figure can't be read here. xStocks fold the multiplier into
 * EVM balances, so one token is one share there; Ondo's EVM tokens have one that no source gives (ADR 0010).
 */
export function unitsPerToken(t: { chain: ChainKey; stock: { provider: string; multiplier: number | null } | null }): number | null {
  if (!t.stock) return 1;
  if (t.chain !== "solana" && t.stock.provider === "xstocks") return 1;
  return t.chain !== "solana" && t.stock.provider === "ondo" ? null : t.stock.multiplier;
}

function optionOf(o: PlacementOption, buyUsd: number): AssetCatalogOption {
  const { total } = o.costPct;
  return {
    issuer: o.issuer,
    chain: o.chain,
    address: o.address,
    symbol: o.symbol,
    state: o.state,
    costUsd: total === null ? null : Math.round(total * buyUsd * 100) / 10_000,
    costPct: total,
    minBuy: o.minBuy,
  };
}

/** An asset with its options in rank order (comparePlacements), as a row of the catalog. */
export function catalogRow(asset: CatalogAsset, options: PlacementOption[], buyUsd: number): AssetCatalogRow {
  const { tokens, unitOf, ...described } = asset;
  const first = options[0];
  const candidate = first ? optionOf(first, buyUsd) : null;
  const token = tokens.find((t) => first && t.chain === first.chain && normalizeAsset(t.chain, t.address) === first.address);
  return {
    ...described,
    unit: { of: unitOf, perToken: token ? unitsPerToken(token) : null },
    best: first?.recommended ? candidate : null,
    candidate,
    why: first?.why ?? null,
    options: options.length,
    checkedAt: first?.checkedAt ?? null,
    session: first?.session ?? null,
    queued: first?.queued ?? false,
    position: first?.position ?? null,
    wait: first?.wait ?? null,
    premiumPct: first?.premiumPct ?? null,
  };
}
