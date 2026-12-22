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
import { explainRanked, networkFees, type PlacementDeps, placementToken, rankTokens } from "./placement.ts";

/**
 * The asset catalog's pages (GET /api/assets/catalog, docs/adr/0012-asset-catalog.md): the assets of a kind, each with the option the
 * placement rules rank first. It has no ranking of its own, reads stored measurements only, and queues a few of a page's options.
 */

/** Browsing pages and themes re-reads thousands of tokens: the grouping and the chains' fees are kept this long. */
const KEPT_MS = 30_000;
/** Measurements one page asks for (ADR 0007: a look has 10 places for everyone). */
export const MEASURED_PER_PAGE = 5;
/** A new strategy's fee limit, %, as in a placement asked for without one. */
const MAX_FEE_PCT = 2;

export interface AssetCatalogDeps extends PlacementDeps {
  funds: Pick<TokenCatalog["funds"], "asOf">;
}

export class AssetCatalogPages {
  private readonly deps: AssetCatalogDeps;
  private readonly groups = new Map<AssetKind, { at: number; assets: CatalogAsset[] }>();
  private fees: { at: number; usd: Promise<PlacementContext["networkFeeUsd"]> } | null = null;

  constructor(deps: AssetCatalogDeps) {
    this.deps = deps;
  }

  private assets(kind: AssetKind, now: number): CatalogAsset[] {
    const kept = this.groups.get(kind);
    if (kept && now - kept.at < KEPT_MS) return kept.assets;
    const { store } = this.deps;
    const metals = kind === "commodity" ? COMMODITY_TOKENS.flatMap((c) => store.getToken(c.chain, c.address) ?? []) : [];
    const assets = catalogAssets(kind, kind === "crypto" ? store.rankedCoins() : [...metals, ...store.stockTokens()]);
    this.groups.set(kind, { at: now, assets });
    return assets;
  }

  private networkFees(now: number): Promise<PlacementContext["networkFeeUsd"]> {
    if (!this.fees || now - this.fees.at >= KEPT_MS) {
      const chains = (Object.keys(CHAINS) as ChainKey[]).filter((c) => this.deps.chains.enabled(c));
      this.fees = { at: now, usd: networkFees(this.deps, chains) };
    }
    return this.fees.usd;
  }

  async page(q: AssetCatalogQuery): Promise<AssetCatalog> {
    const now = this.deps.now?.() ?? new Date();
    const all = this.assets(q.kind, now.getTime());
    const shown = all.filter((a) => inTheme(a, q.theme));
    const networkFeeUsd = await this.networkFees(now.getTime());
    // Where the money lands isn't asked: moving it between chains is not counted, as in a placement without a deposit.
    const fundingPct = Object.fromEntries(Object.keys(CHAINS).map((c) => [c, 0]));
    const ctx: PlacementContext = {
      buyUsd: q.buyUsd,
      maxFeePct: MAX_FEE_PCT,
      now: now.toISOString(),
      rules: DEFAULT_PLACEMENT_RULES,
      networkFeeUsd,
      fundingPct,
    };
    const ranked = shown.slice(q.offset, q.offset + q.limit).map((asset) => {
      const tokens = asset.tokens.map(placementToken);
      return { asset, tokens, options: rankTokens(this.deps, tokens, ctx) };
    });
    this.measure(
      ranked.map((r) => r.options),
      ctx,
    );
    const themes = THEMES_OF_KIND[q.kind].map((theme) => ({ theme, count: all.filter((a) => a.theme === theme).length }));
    const crypto = q.kind === "crypto";
    return {
      kind: q.kind,
      theme: q.theme ?? null,
      buyUsd: q.buyUsd,
      themes: themes.filter((t) => t.count > 0),
      rows: ranked.map((r) => catalogRow(r.asset, explainRanked(this.deps, r.tokens, r.options, ctx), q.buyUsd)),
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
