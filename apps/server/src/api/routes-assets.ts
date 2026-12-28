import {
  COW_VENUE,
  AssetCatalog,
  AssetCatalogQuery,
  isMultiChain,
  AssetRepresentationGroup,
  BenchmarkReport,
  BenchmarkRequest,
  BasketAlternatives,
  CHAINS,
  Capabilities,
  DEFAULT_PLACEMENT_RULES,
  LiquidityAnswer,
  LiquidityRequest,
  MarketStatus,
  marketPhaseAt,
  nextMarketPhaseChange,
  Operation,
  Placement,
  PlacementRequest,
  Tradability,
  TradabilityRequest,
  liquidityProfile,
  normalizeAsset,
  type ChainKey,
  type Settings,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { AssetCatalogPages } from "../engine/asset-catalog.ts";
import { PlacementError, previewPlacement } from "../engine/placement.ts";
import { basketAlternatives, representationsOf } from "../engine/representations.ts";
import { DEFAULT_SIZES_USD, assessTradability, lastTradability } from "../engine/tradability.ts";

/** Token × size pairs one assessment may quote (each is a buy, a sell and a read-only quote). */
const MAX_SIZES_PER_ASSESSMENT = 60;
import { HttpError, requireAdmin, type ZodApi } from "./request.ts";
import { benchmarkReports, runBenchmark } from "../engine/benchmark.ts";

/** An asset that can't be placed, as the API refuses it: an ambiguous one with what it may mean. */
export function placementRefusal(err: PlacementError): HttpError {
  const answer = new HttpError(err.code === "ambiguous" ? 409 : 404, err.code, err.message, err.nextAction);
  answer.candidates = err.candidates;
  return answer;
}

/** A venue of a chain: whether the settings let a buy go through it, and what it is. */
type VenueRow = Capabilities["chains"][number]["venues"][number];
type VenueSettings = Settings["venues"];

function solanaVenues({ jupiterOrder }: VenueSettings): VenueRow[] {
  return [
    { id: "jupiter-metis", executable: true, note: "Jupiter Swap API: AMM and aggregator routes, checked and signed here" },
    {
      id: "jupiter-order",
      executable: jupiterOrder.enabled,
      note: jupiterOrder.enabled
        ? `Jupiter Swap API V2 /order + /execute: RFQ market makers (JupiterZ; Ondo tokens trade there in market hours). Used when it pays at least ${jupiterOrder.minAdvantageBps / 100}% more than Metis and its transaction passes the order guard; bought to the wallet, forwarded afterwards if need be`
        : "Jupiter Swap API V2 /order (formerly Ultra): quotes only until venues.jupiterOrder is turned on in Settings. OKX and DFlow routes are never used: their transactions can't be verified",
    },
  ];
}

function uniswapVenue({ uniswapApi }: VenueSettings, keyed: boolean): VenueRow {
  const note = !keyed
    ? "Uniswap Trading API: not connected (needs DIVERSIFY_UNISWAP_API_KEY)"
    : uniswapApi.enabled
      ? `Uniswap Trading API classic routes (V2/V3 pools) through the Universal Router, used when they pay at least ${uniswapApi.minAdvantageBps / 100}% more than the on-chain routes; exact-amount approvals, bought to the wallet. UniswapX is quoted only`
      : "Uniswap Trading API: quotes only until venues.uniswapApi is turned on in Settings; UniswapX is never executed";
  return { id: "uniswap-api", executable: keyed && uniswapApi.enabled, note };
}

function kyberVenue({ kyberswap }: VenueSettings): VenueRow {
  return {
    id: "kyberswap",
    executable: kyberswap.enabled,
    note: kyberswap.enabled
      ? `KyberSwap aggregator (pools and market makers) through its pinned router, used when it pays at least ${kyberswap.minAdvantageBps / 100}% more than the on-chain routes; exact-amount approvals, bought to the wallet`
      : "KyberSwap aggregator: quotes only until venues.kyberswap is turned on in Settings",
  };
}

const COW_ROW: VenueRow = {
  id: COW_VENUE,
  executable: false,
  note: "CoW Protocol: a price to compare with (its solvers reach market makers no pool shows). Nothing can be bought there from here and no setting changes that; for tokenized stocks it can't verify its price itself",
};

/** Each venue covers the chains it has a router pinned for, or is asked about; the Trading API also needs its key to be available at all. */
function venuesOf(app: App, chain: ChainKey): VenueRow[] {
  const { kind, dexes } = CHAINS[chain];
  const settings = app.store.getSettings().venues;
  if (kind === "solana") return solanaVenues(settings);
  if (kind === "mock") return [{ id: "simulator", executable: true, note: "in-memory pools, no real funds" }];
  return [
    ...dexes.map((d) => ({ id: d, executable: true, note: "on-chain quoter, router pinned in code" })),
    ...(app.chains.uniswapRouterPinned(chain) ? [uniswapVenue(settings, Boolean(app.config.uniswapApiKey))] : []),
    ...(app.chains.kyberRouterPinned(chain) ? [kyberVenue(settings)] : []),
    ...(app.chains.cowPriced(chain) ? [COW_ROW] : []),
  ];
}

/**
 * Capabilities, tradability and representations: what an agent needs to choose assets without probing token by token.
 *
 *   GET  /api/capabilities                         chains, venues (executable or quotes only), reference sources, issuers in the catalog
 *   POST /api/assets/placement                     where to buy an asset: every issuer's token on every chain, checked by the placement rules, by cost
 *   GET  /api/assets/catalog?kind&theme&buyUsd     browse assets by kind and theme, each with the option the placement rules rank first
 *   POST /api/liquidity                            liquidity profiles of a basket's tokens (MAX_BASKET_ITEMS) from their last quotes; tokens not measured lately are queued
 *   GET  /api/market                               the US market now (pre, regular, after-hours, overnight, closed), when that changes,
 *                                                  and which reference sources price the share in each part of the day
 *   POST /api/tradability                          start quoting tokens at sizes, both ways (an operation; read it by id)
 *   POST /api/baskets/:id/tradability              the same for a basket, each token at its share of an amount
 *   GET  /api/baskets/:id/alternatives             for each stock of a basket, the same share from other issuers on its chain that may be
 *                                                  added as the item's fallbacks (catalog only, no quotes)
 *   GET  /api/tradability/:chain/:address          the last assessment of a token (with its time)
 *   GET  /api/operations/:id                       a background operation and its result
 *   GET  /api/assets/representations?query=NVDA    every token of one underlying, by issuer and chain, with its last assessment
 *
 * Quotes are read, never executed. All of it is open to any API key scope: nothing here moves money or changes settings.
 */
export function registerAssetRoutes(r: ZodApi, app: App): void {
  r.get("/api/market", { schema: { response: { 200: MarketStatus } } }, async () => {
    const refs = app.catalog.references;
    const at = new Date();
    return {
      at: at.toISOString(),
      phase: marketPhaseAt(at),
      nextChangeAt: nextMarketPhaseChange(at).toISOString(),
      coverage: refs.coverage(),
      sources: refs.status().map((p) => ({
        id: p.id,
        label: p.label,
        configured: p.configured,
        state: p.state,
        extendedHours: refs.coversExtendedHours(p.id),
        overnight: refs.coversOvernight(p.id),
      })),
    };
  });

  r.get("/api/capabilities", { schema: { response: { 200: Capabilities } } }, async () => {
    const enabled = (Object.keys(CHAINS) as ChainKey[]).filter((c) => app.chains.enabled(c));
    const rows = app.store.db
      .prepare(
        `SELECT chain, json_extract(stock, '$.provider') provider, COUNT(*) n, SUM(CASE WHEN liquidity_usd IS NOT NULL THEN 1 ELSE 0 END) liq
         FROM tokens WHERE asset_class = 'stock' GROUP BY chain, provider ORDER BY chain, provider`,
      )
      .all() as { chain: ChainKey; provider: string | null; n: number; liq: number }[];
    return {
      chains: (Object.keys(CHAINS) as ChainKey[]).map((chain) => ({ chain, enabled: enabled.includes(chain), venues: venuesOf(app, chain) })),
      referencePrices: app.catalog.references.status().map((p) => ({
        id: p.id,
        configured: p.configured,
        extendedHours: app.catalog.references.coversExtendedHours(p.id),
        overnight: app.catalog.references.coversOvernight(p.id),
        note:
          p.id === "pyth"
            ? "Pyth US equity feeds (needs DIVERSIFY_PYTH_API_KEY)"
            : "issuer API (xStocks; Ondo tokens use the xStocks price of the same share); overnight only while its quote moves",
      })),
      issuers: rows.map((r) => ({ provider: r.provider ?? "unknown", chain: r.chain, tokens: Number(r.n), withLiquidity: Number(r.liq) })),
      features: [
        "one-time runs",
        "unavailableFunds keep/redistribute",
        "closedMarket wait/last_close",
        "pricing policies (STRICT_MARKET_HOURS, EXTENDED_HOURS, ADAPTIVE, TWENTY_FOUR_SEVEN_VERIFIED, ANY_TIME_DEX)",
        "tradability (buy and sell quotes)",
        "catalog availability filters",
        "reconciliation",
      ],
    };
  });

  const startAssessment = (chain: ChainKey, tokens: string[], sizesUsd: (token: string) => number[] | undefined, maxImpactBps?: number) => {
    if (!app.chains.enabled(chain))
      throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server`, "Pick an enabled chain (get_capabilities).");
    // Quotes share the venue's rate limit with real buys (Jupiter keyless: one every 2 s): one assessment at a time, bounded.
    const quotes = tokens.reduce((n, t) => n + (sizesUsd(t)?.length ?? DEFAULT_SIZES_USD.length), 0);
    if (quotes > MAX_SIZES_PER_ASSESSMENT) {
      throw new HttpError(
        400,
        "too_large",
        `${quotes} token sizes in one assessment; at most ${MAX_SIZES_PER_ASSESSMENT}`,
        "Split the tokens over several assessments, one after the other, or quote fewer sizes.",
      );
    }
    const unknown = tokens.filter((t) => !app.store.getToken(chain, normalizeAsset(chain, t)));
    if (unknown.length) {
      throw new HttpError(
        400,
        "not_in_catalog",
        `Not in the catalog: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ", ..." : ""}`,
        "Find them with search_tokens, or have them imported first (import_token, admin scope).",
      );
    }
    try {
      return app.operations.start(
        "tradability",
        tokens.length,
        async (step) => {
          const out: Tradability[] = [];
          for (const [i, token] of tokens.entries()) {
            const sizes = sizesUsd(token);
            out.push(await assessTradability(app, { chain, token, ...(sizes ? { sizesUsd: sizes } : {}), ...(maxImpactBps ? { maxImpactBps } : {}) }));
            step(i + 1);
          }
          return out;
        },
        { maxOfKind: 1 },
      );
    } catch (err) {
      throw new HttpError(
        429,
        "too_many_operations",
        err instanceof Error ? err.message : String(err),
        "Wait for a running operation to finish (get_operation_status), then start again.",
      );
    }
  };

  r.post("/api/tradability", { schema: { body: TradabilityRequest, response: { 200: Operation } } }, async (req) =>
    startAssessment(req.body.chain, req.body.tokens, () => req.body.sizesUsd, req.body.maxImpactBps),
  );

  r.post(
    "/api/baskets/:id/tradability",
    {
      schema: { params: z.object({ id: z.string() }), body: z.strictObject({ amountUsd: z.number().positive().max(1_000_000) }), response: { 200: Operation } },
    },
    async (req) => {
      const basket = app.store.getBasket(req.params.id);
      if (!basket) throw new HttpError(404, "not_found", "Basket not found", "List baskets (list_baskets) for valid ids.");
      // One assessment covers one chain; a basket across chains is assessed one chain at a time.
      if (isMultiChain(basket))
        throw new HttpError(
          409,
          "multi_chain_basket",
          "This basket has tokens on several chains",
          "Assess each chain's tokens with POST /api/tradability (chain, tokens).",
        );
      const tokens = basket.items.filter((i) => i.token !== "cash").map((i) => i.token);
      // Each token at the share of the amount its weight gives it: what a batch of that size would buy of it.
      const share = new Map(basket.items.map((i) => [i.token, Math.max(0.01, Math.round(((req.body.amountUsd * i.weightBps) / 10_000) * 100) / 100)]));
      return startAssessment(basket.chain, tokens, (t) => [share.get(t)!]);
    },
  );

  r.get("/api/baskets/:id/alternatives", { schema: { params: z.object({ id: z.string() }), response: { 200: BasketAlternatives } } }, async (req) => {
    const basket = app.store.getBasket(req.params.id);
    if (!basket) throw new HttpError(404, "not_found", "Basket not found", "List baskets (list_baskets) for valid ids.");
    return basketAlternatives(app.store, basket);
  });

  r.get(
    "/api/tradability/:chain/:address",
    { schema: { params: z.object({ chain: z.enum(Object.keys(CHAINS) as [ChainKey, ...ChainKey[]]), address: z.string() }), response: { 200: Tradability } } },
    async (req) => {
      const t = lastTradability(app.store, req.params.chain, req.params.address);
      if (!t) throw new HttpError(404, "not_assessed", "This token has not been assessed yet", "Start an assessment (get_tradability).");
      return t;
    },
  );

  // Coverage benchmark: the whole catalog counted, a seeded sample quoted both ways (engine/benchmark.ts). Starting one spends the
  // venue's rate limit for a while, so it takes the admin scope; reading the reports doesn't.
  r.post("/api/benchmarks", { schema: { body: BenchmarkRequest, response: { 200: Operation } } }, async (req) => {
    requireAdmin(req);
    const opts = req.body;
    if (!app.chains.enabled(opts.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[opts.chain].name} is disabled on this server`);
    try {
      return app.operations.start("benchmark", opts.sample, (step) => runBenchmark(app, opts, step), { maxOfKind: 1 });
    } catch (err) {
      throw new HttpError(
        429,
        "too_many_operations",
        err instanceof Error ? err.message : String(err),
        "Wait for the running benchmark (get_operation_status).",
      );
    }
  });

  r.get(
    "/api/benchmarks/:chain",
    { schema: { params: z.object({ chain: z.enum(Object.keys(CHAINS) as [ChainKey, ...ChainKey[]]) }), response: { 200: z.array(BenchmarkReport) } } },
    async (req) => benchmarkReports(app.store, req.params.chain),
  );

  r.get("/api/operations/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: Operation } } }, async (req) => {
    const op = app.operations.get(req.params.id);
    if (!op) throw new HttpError(404, "not_found", "Operation not found", "Operations are kept for a day; start it again.");
    return op;
  });

  r.get(
    "/api/assets/representations",
    { schema: { querystring: z.object({ query: z.string().min(1).max(64) }), response: { 200: z.array(AssetRepresentationGroup) } } },
    async (req) => representationsOf(app.store, req.query.query),
  );

  // Where to buy an asset: the last assessments, each chain's fee now and the lane model. Reads the chains' fee estimates: bounded.
  r.post(
    "/api/assets/placement",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { body: PlacementRequest, response: { 200: Placement } } },
    async (req) => {
      try {
        return await previewPlacement({ store: app.store, chains: app.chains, prices: app.prices, liquidity: app.liquidity }, req.body);
      } catch (err) {
        if (!(err instanceof PlacementError)) throw err;
        throw placementRefusal(err);
      }
    },
  );

  // Browsing: stored measurements ranked by the placement rules. A page asks for no measurement (engine/asset-catalog.ts).
  const pages = new AssetCatalogPages({ store: app.store, chains: app.chains, prices: app.prices, liquidity: app.liquidity, funds: app.catalog.funds });
  r.get(
    "/api/assets/catalog",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { querystring: AssetCatalogQuery, response: { 200: AssetCatalog } } },
    async (req) => pages.page(req.query),
  );

  // Liquidity profiles from the last quotes. Looking is enough to measure: tokens never measured, or not lately for their class, go
  // into the queue (engine/liquidity-watch.ts: at most 10 per look, budgeted, behind real buys). Reads the store only.
  r.post(
    "/api/liquidity",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { body: LiquidityRequest, response: { 200: LiquidityAnswer } } },
    async (req) => {
      const asked = req.body.tokens.map((t) => {
        const address = normalizeAsset(t.chain, t.address);
        return { chain: t.chain, address, buyUsd: t.buyUsd, token: app.store.getToken(t.chain, address) };
      });
      const unknown = asked.filter((r) => !r.token);
      const rows = asked.filter((r) => r.token);
      // One the catalog doesn't know is named; it doesn't cost the others their answer.
      if (rows.length === 0) {
        throw new HttpError(
          404,
          "not_in_catalog",
          `Not in the catalog: ${unknown
            .slice(0, 5)
            .map((r) => r.address)
            .join(", ")}${unknown.length > 5 ? ", ..." : ""}`,
          "Find them with search_tokens, or have them imported first (import_token, admin scope).",
        );
      }
      if (req.body.check)
        app.liquidity.enqueueLook(rows.map((r) => ({ chain: r.chain, address: r.address, ...(r.buyUsd === undefined ? {} : { buyUsd: r.buyUsd }) })));
      const now = new Date().toISOString();
      return {
        profiles: rows.map((r) => {
          const m = r.token?.market ?? null;
          const profile = liquidityProfile(r.chain, r.address, lastTradability(app.store, r.chain, r.address), {
            now,
            ...(r.buyUsd === undefined ? {} : { buyUsd: r.buyUsd }),
            maxOneWayCostPct: DEFAULT_PLACEMENT_RULES.maxOneWayCostPct,
            maxAgeHours: DEFAULT_PLACEMENT_RULES.maxQuoteAgeHours,
            market: m ? { poolsUsd: m.poolsUsd ?? m.liquidityUsd, volume24hUsd: m.volume24hUsd } : null,
            stock: r.token?.assetClass === "stock",
          });
          const position = app.liquidity.position(r.chain, r.address);
          return { ...profile, queued: position !== null, position, wait: app.liquidity.waitOf(r.chain, r.address) };
        }),
        pending: app.liquidity.pending(),
        unknown: unknown.map((r) => ({ chain: r.chain, address: r.address })),
      };
    },
  );
}
