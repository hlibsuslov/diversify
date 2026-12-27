import { setImmediate as nextTurn } from "node:timers/promises";
import {
  type AssetCatalog,
  type AssetCatalogQuery,
  type AssetCatalogRow,
  assetFacets,
  AssetKind,
  type CatalogAsset,
  catalogAssets,
  catalogRow,
  CHAINS,
  type ChainKey,
  COMMODITY_TOKENS,
  DEFAULT_PLACEMENT_RULES,
  everyKind,
  inTheme,
  isUsMarketOpen,
  keepRows,
  keepTokens,
  needsEveryRow,
  type PlacementContext,
  searchAssets,
  sortByCost,
  sortByTicker,
  THEMES_OF_KIND,
} from "@diversify/shared";
import type { TokenCatalog } from "../tokens/catalog.ts";
import type { LiquidityWatch } from "./liquidity-watch.ts";
import { type BuyTerms, buyTerms, explainRanked, networkFees, type PlacementDeps, placementToken, rankTokens } from "./placement.ts";

/**
 * The asset catalog's pages (GET /api/assets/catalog, docs/adr/0012-asset-catalog.md): the assets of a kind, each with the option the
 * placement rules rank first. It has no ranking of its own and only reads: a list looked through asks no venue, however long it is. An
 * asset is measured when somebody opens it (engine/placement.ts).
 */

/** A row that is shown and the chains' fees are at most this old. */
const KEPT_MS = 30_000;
/** For the order by cost and the filters about costs a row may be older: every asset is ranked for them, and measurements last for hours. */
const ORDER_KEPT_MS = 2 * 60_000;
/** Which tokens make an asset and the order of the assets: thousands of tokens are read for it, and the issuers' lists change once a day. */
const GROUPS_KEPT_MS = 5 * 60_000;
/** Stock tokens read at a time, about 5 ms. */
const READ_AT_ONCE = 250;
/** Buys (an amount, a strategy, the networks and issuers kept to) whose rows are kept at once. */
const MAX_BUYS = 6;

export interface AssetCatalogDeps extends PlacementDeps {
  funds: Pick<TokenCatalog["funds"], "asOf">;
  liquidity?: NonNullable<PlacementDeps["liquidity"]> & Pick<LiquidityWatch, "glance">;
}

/** Ranked rows of one buy by asset: pages, orders and filters of the same buy share them, and so do requests at the same time. */
type RankedRows = Map<string, { at: number; row: AssetCatalogRow }>;

export class AssetCatalogPages {
  private readonly deps: AssetCatalogDeps;
  private readonly groups = new Map<AssetKind, { at: number; assets: Promise<CatalogAsset[]> }>();
  private readonly rows = new Map<string, RankedRows>();
  private readonly fees = new Map<string, { at: number; usd: Promise<PlacementContext["networkFeeUsd"]> }>();

  constructor(deps: AssetCatalogDeps) {
    this.deps = deps;
  }

  private assets(kind: AssetKind, now: number): Promise<CatalogAsset[]> {
    const kept = this.groups.get(kind);
    if (kept && now - kept.at < GROUPS_KEPT_MS) return kept.assets;
    const assets = this.group(kind);
    this.groups.set(kind, { at: now, assets });
    assets.catch(() => this.groups.delete(kind));
    return assets;
  }

  private async group(kind: AssetKind): Promise<CatalogAsset[]> {
    const { store } = this.deps;
    if (kind === "crypto") return catalogAssets(kind, store.rankedCoins());
    const tokens = kind === "commodity" ? COMMODITY_TOKENS.flatMap((c) => store.getToken(c.chain, c.address) ?? []) : [];
    let at = { chain: "", address: "" };
    for (;;) {
      const part = store.stockTokensAfter(at, READ_AT_ONCE);
      tokens.push(...part);
      if (part.length < READ_AT_ONCE) return catalogAssets(kind, tokens);
      at = part.at(-1)!;
      await nextTurn();
    }
  }

  private networkFees(terms: BuyTerms, now: number): Promise<PlacementContext["networkFeeUsd"]> {
    for (const [k, kept] of this.fees) if (now - kept.at >= KEPT_MS) this.fees.delete(k);
    const key = JSON.stringify([terms.level, terms.transfers, terms.vaultOn]);
    const kept = this.fees.get(key);
    if (kept) return kept.usd;
    const chains = (Object.keys(CHAINS) as ChainKey[]).filter((c) => this.deps.chains.enabled(c));
    const usd = networkFees(this.deps, chains, terms);
    this.fees.set(key, { at: now, usd });
    return usd;
  }

  /** Within a theme from the start: what is listed under two kinds is kept under one of them, and the theme may be the other's. */
  private async everyKind(theme: AssetCatalogQuery["theme"], now: number): Promise<CatalogAsset[]> {
    const kinds = await Promise.all(AssetKind.options.map((k) => this.assets(k, now)));
    return everyKind(theme ? kinds.map((k) => k.filter((a) => inTheme(a, theme))) : kinds);
  }

  /** The assets of a kind, or of every kind, as many as answer the question; only their order and their tokens are settled, nothing is ranked. */
  private async asked(q: AssetCatalogQuery, now: number): Promise<{ all: CatalogAsset[]; found: CatalogAsset[] }> {
    const all = q.kind ? await this.assets(q.kind, now) : await this.everyKind(q.theme, now);
    if (q.theme || !q.q)
      return {
        all,
        found: searchAssets(
          all.filter((a) => inTheme(a, q.theme)),
          q.q ?? "",
          q.underlyings,
        ),
      };
    // Asked for by name, a leveraged fund is found too, after everything that answers as well.
    const ordered = [...all.filter((a) => inTheme(a, undefined)), ...all.filter((a) => !inTheme(a, undefined))];
    return { all, found: searchAssets(ordered, q.q, q.underlyings) };
  }

  /** The rows kept for a buy; the buy asked about longest ago makes room for a new one. */
  private rowsOf(q: AssetCatalogQuery): RankedRows {
    const key = JSON.stringify([q.buyUsd, q.strategyId, [...(q.chains ?? [])].sort(), [...(q.issuers ?? [])].sort()]);
    const rows = this.rows.get(key) ?? new Map();
    this.rows.delete(key);
    this.rows.set(key, rows);
    if (this.rows.size > MAX_BUYS) this.rows.delete(this.rows.keys().next().value!);
    return rows;
  }

  private async context(q: AssetCatalogQuery, now: Date): Promise<PlacementContext> {
    const terms = buyTerms(this.deps.store, q.strategyId);
    return {
      buyUsd: q.buyUsd,
      maxFeePct: terms.maxFeePct,
      now: now.toISOString(),
      rules: DEFAULT_PLACEMENT_RULES,
      networkFeeUsd: await this.networkFees(terms, now.getTime()),
      // Where the money lands isn't asked: moving it between chains is not counted, as in a placement without a deposit.
      fundingPct: Object.fromEntries(Object.keys(CHAINS).map((c) => [c, 0])),
    };
  }

  /** The assets' rows, ranked again where the one kept is older than `maxAge`. */
  private async ranked(assets: readonly CatalogAsset[], ctx: PlacementContext, kept: RankedRows, maxAge: number): Promise<AssetCatalogRow[]> {
    const now = () => (this.deps.now?.() ?? new Date()).getTime();
    const { liquidity } = this.deps;
    const deps: PlacementDeps = liquidity
      ? { ...this.deps, liquidity: { ...liquidity.glance(), enqueueSpare: (...a) => liquidity.enqueueSpare(...a) } }
      : this.deps;
    const rows: AssetCatalogRow[] = [];
    for (const grouped of assets) {
      const known = kept.get(grouped.id);
      if (known && now() - known.at < maxAge) {
        rows.push(known.row);
        continue;
      }
      // The tokens as they are now: a halt since the grouping counts.
      const asset = { ...grouped, tokens: grouped.tokens.map((t) => this.deps.store.getToken(t.chain, t.address) ?? t) };
      const tokens = asset.tokens.map(placementToken);
      const options = explainRanked(deps, tokens, rankTokens(deps, tokens, ctx), ctx);
      const found = catalogRow(asset, options, ctx.buyUsd);
      // A list waits for no place in the queue: it asked for none.
      const row = found.wait?.why === "queue_full" ? { ...found, wait: null } : found;
      kept.set(grouped.id, { at: now(), row });
      rows.push(row);
      // Between rows everything else gets its turn: a page is up to 150 options, and the engine runs on this thread.
      await nextTurn();
    }
    return rows;
  }

  /** The assets a question about costs leaves, in its order: known only once every one of them is ranked. */
  private async byCost(q: AssetCatalogQuery, assets: readonly CatalogAsset[], ctx: PlacementContext, kept: RankedRows): Promise<CatalogAsset[]> {
    const left = keepRows(await this.ranked(assets, ctx, kept, ORDER_KEPT_MS), q);
    const byId = new Map(assets.map((a) => [a.id, a]));
    return (q.sort === "cost" ? sortByCost(left, q.desc ?? false) : left).flatMap((r) => byId.get(r.id) ?? []);
  }

  async page(q: AssetCatalogQuery): Promise<AssetCatalog> {
    const now = this.deps.now?.() ?? new Date();
    const { all, found } = await this.asked(q, now.getTime());
    const left = keepTokens(found, q);
    const inOrder = q.sort === "name" ? sortByTicker(left, q.desc ?? false) : left;
    const ctx = await this.context(q, now);
    const kept = this.rowsOf(q);
    const assets = needsEveryRow(q) ? await this.byCost(q, inOrder, ctx, kept) : inOrder;
    const themes = (q.kind ? THEMES_OF_KIND[q.kind] : []).map((theme) => ({ theme, count: all.filter((a) => a.theme === theme).length }));
    const crypto = q.kind === "crypto";
    return {
      kind: q.kind ?? null,
      theme: q.theme ?? null,
      buyUsd: q.buyUsd,
      themes: themes.filter((t) => t.count > 0),
      ...assetFacets(found),
      rows: await this.ranked(assets.slice(q.offset, q.offset + q.limit), ctx, kept, KEPT_MS),
      total: assets.length,
      session: crypto ? null : isUsMarketOpen(now) ? "open" : "closed",
      fundsAsOf: crypto ? null : this.deps.funds.asOf(),
    };
  }
}
