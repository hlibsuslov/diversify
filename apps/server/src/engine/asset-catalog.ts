import { setImmediate as nextTurn } from "node:timers/promises";
import {
  type AssetCatalog,
  type AssetCatalogQuery,
  type AssetKind,
  type CatalogAsset,
  catalogAssets,
  catalogRow,
  CHAINS,
  type ChainKey,
  COMMODITY_TOKENS,
  DEFAULT_PLACEMENT_RULES,
  inTheme,
  isUsMarketOpen,
  type PlacementContext,
  THEMES_OF_KIND,
} from "@diversify/shared";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { type BuyTerms, buyTerms, explainRanked, networkFees, type PlacementDeps, type PlacementToken, placementToken, rankTokens } from "./placement.ts";

/**
 * The asset catalog's pages (GET /api/assets/catalog, docs/adr/0012-asset-catalog.md): the assets of a kind, each with the option the
 * placement rules rank first. It has no ranking of its own, reads stored measurements only, and queues a few of a page's options.
 */

/** The ranked pages and the chains' fees are kept this long. */
const KEPT_MS = 30_000;
/** Which tokens make an asset and the order of the assets: thousands of tokens are read for it, and the issuers' lists change once a day. */
const GROUPS_KEPT_MS = 5 * 60_000;
/** Stock tokens read at a time, about 5 ms. */
const READ_AT_ONCE = 250;
/** Ranked pages kept at once: more than a person turns in half a minute. */
const MAX_PAGES = 100;
/** Measurements one page asks for (ADR 0007: a look has 10 places for everyone). */
export const MEASURED_PER_PAGE = 5;

export interface AssetCatalogDeps extends PlacementDeps {
  funds: Pick<TokenCatalog["funds"], "asOf">;
}

export class AssetCatalogPages {
  private readonly deps: AssetCatalogDeps;
  private readonly groups = new Map<AssetKind, { at: number; assets: Promise<CatalogAsset[]> }>();
  private readonly pages = new Map<string, { at: number; page: Promise<AssetCatalog> }>();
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

  /** A page as ranked at most KEPT_MS ago; asked for twice at once, it is ranked once. */
  page(q: AssetCatalogQuery): Promise<AssetCatalog> {
    const now = this.deps.now?.() ?? new Date();
    const key = JSON.stringify([q.kind, q.theme, q.buyUsd, q.offset, q.limit, q.strategyId]);
    for (const [k, kept] of this.pages) if (now.getTime() - kept.at >= KEPT_MS || this.pages.size > MAX_PAGES) this.pages.delete(k);
    const kept = this.pages.get(key);
    if (kept) return kept.page;
    const page = this.rank(q, now);
    this.pages.set(key, { at: now.getTime(), page });
    page.catch(() => this.pages.delete(key));
    return page;
  }

  private async rank(q: AssetCatalogQuery, now: Date): Promise<AssetCatalog> {
    const all = await this.assets(q.kind, now.getTime());
    const shown = all.filter((a) => inTheme(a, q.theme));
    const terms = buyTerms(this.deps.store, q.strategyId);
    const networkFeeUsd = await this.networkFees(terms, now.getTime());
    // Where the money lands isn't asked: moving it between chains is not counted, as in a placement without a deposit.
    const fundingPct = Object.fromEntries(Object.keys(CHAINS).map((c) => [c, 0]));
    const ctx: PlacementContext = {
      buyUsd: q.buyUsd,
      maxFeePct: terms.maxFeePct,
      now: now.toISOString(),
      rules: DEFAULT_PLACEMENT_RULES,
      networkFeeUsd,
      fundingPct,
    };
    const ranked: { asset: CatalogAsset; tokens: PlacementToken[]; options: ReturnType<typeof rankTokens> }[] = [];
    for (const grouped of shown.slice(q.offset, q.offset + q.limit)) {
      // The tokens as they are now: a halt since the grouping counts.
      const asset = { ...grouped, tokens: grouped.tokens.map((t) => this.deps.store.getToken(t.chain, t.address) ?? t) };
      const tokens = asset.tokens.map(placementToken);
      ranked.push({ asset, tokens, options: rankTokens(this.deps, tokens, ctx) });
      // Between rows everything else gets its turn: a page is up to 150 options, and the engine runs on this thread.
      await nextTurn();
    }
    this.measure(
      ranked.map((r) => r.options),
      ctx,
    );
    const rows: AssetCatalog["rows"] = [];
    for (const r of ranked) {
      rows.push(catalogRow(r.asset, explainRanked(this.deps, r.tokens, r.options, ctx), q.buyUsd));
      await nextTurn();
    }
    const themes = THEMES_OF_KIND[q.kind].map((theme) => ({ theme, count: all.filter((a) => a.theme === theme).length }));
    const crypto = q.kind === "crypto";
    return {
      kind: q.kind,
      theme: q.theme ?? null,
      buyUsd: q.buyUsd,
      themes: themes.filter((t) => t.count > 0),
      rows,
      total: shown.length,
      session: crypto ? null : isUsMarketOpen(now) ? "open" : "closed",
      fundsAsOf: crypto ? null : this.deps.funds.asOf(),
    };
  }

  /** One option of each row, from the top of the page: its best, or the first that may become it and isn't measured lately. */
  private measure(rows: ReturnType<typeof rankTokens>[], ctx: PlacementContext): void {
    const { liquidity } = this.deps;
    if (!liquidity) return;
    let waiting = 0;
    for (const options of rows) {
      for (const o of options) {
        if (waiting >= MEASURED_PER_PAGE) return;
        if (o.eligible === false) break;
        const asked = liquidity.enqueueSpare({ chain: o.chain, address: o.address, buyUsd: ctx.buyUsd }, { maxCostPct: ctx.rules.maxOneWayCostPct });
        if (liquidity.position(o.chain, o.address) !== null) waiting++;
        // Measured lately and still not the best: the next one may be.
        if (asked !== "fresh" || o.recommended) break;
      }
    }
  }
}
