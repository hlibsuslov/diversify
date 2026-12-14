import {
  AssetRepresentationGroup,
  BenchmarkReport,
  BenchmarkRequest,
  CHAINS,
  Capabilities,
  Operation,
  TokenQuery,
  Tradability,
  TradabilityRequest,
  normalizeAsset,
  stockCompany,
  stockTickersFor,
  tradabilitySummary,
  type ChainKey,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { DEFAULT_SIZES_USD, assessTradability, lastTradability } from "../engine/tradability.ts";

/** Token × size pairs one assessment may quote (each is a buy, a sell and a read-only quote). */
const MAX_SIZES_PER_ASSESSMENT = 60;
import { HttpError, requireAdmin, type ZodApi } from "./http.ts";
import { benchmarkReports, runBenchmark } from "../engine/benchmark.ts";

/**
 * Capabilities, tradability and representations: what an agent needs to choose assets without probing token by token.
 *
 *   GET  /api/capabilities                         chains, venues (executable or quotes only), reference sources, issuers in the catalog
 *   POST /api/tradability                          start quoting tokens at sizes, both ways (an operation; read it by id)
 *   POST /api/baskets/:id/tradability              the same for a basket, each token at its share of an amount
 *   GET  /api/tradability/:chain/:address          the last assessment of a token (with its time)
 *   GET  /api/operations/:id                       a background operation and its result
 *   GET  /api/assets/representations?query=NVDA    every token of one underlying, by issuer and chain, with its last assessment
 *
 * Quotes are read, never executed. All of it is open to any API key scope: nothing here moves money or changes settings.
 */
export function registerAssetRoutes(r: ZodApi, app: App): void {
  r.get("/api/capabilities", { schema: { response: { 200: Capabilities } } }, async () => {
    const enabled = (Object.keys(CHAINS) as ChainKey[]).filter((c) => app.chains.enabled(c));
    const venues = (chain: ChainKey) => {
      const kind = CHAINS[chain].kind;
      if (kind === "solana")
        return [
          { id: "jupiter-metis", executable: true, note: "Jupiter Swap API: AMM and aggregator routes, checked and signed here" },
          {
            id: "jupiter-order",
            executable: false,
            note: "Jupiter Swap API V2 /order (formerly Ultra): also RFQ market makers and other aggregators (Ondo tokens trade there in market hours); quotes only, its transactions can't be checked by the swap guard yet",
          },
        ];
      if (kind === "evm") return CHAINS[chain].dexes.map((d) => ({ id: d, executable: true, note: "on-chain quoter, router pinned in code" }));
      return [{ id: "simulator", executable: true, note: "in-memory pools, no real funds" }];
    };
    const rows = app.store.db
      .prepare(
        `SELECT chain, json_extract(stock, '$.provider') provider, COUNT(*) n, SUM(CASE WHEN liquidity_usd IS NOT NULL THEN 1 ELSE 0 END) liq
         FROM tokens WHERE asset_class = 'stock' GROUP BY chain, provider ORDER BY chain, provider`,
      )
      .all() as { chain: ChainKey; provider: string | null; n: number; liq: number }[];
    return {
      chains: (Object.keys(CHAINS) as ChainKey[]).map((chain) => ({ chain, enabled: enabled.includes(chain), venues: venues(chain) })),
      referencePrices: app.catalog.references.status().map((p) => ({
        id: p.id,
        configured: p.configured,
        extendedHours: app.catalog.references.coversExtendedHours(p.id),
        note:
          p.id === "pyth" ? "Pyth US equity feeds (needs DIVERSIFY_PYTH_API_KEY)" : "issuer API (xStocks; Ondo tokens use the xStocks price of the same share)",
      })),
      issuers: rows.map((r) => ({ provider: r.provider ?? "unknown", chain: r.chain, tokens: Number(r.n), withLiquidity: Number(r.liq) })),
      features: [
        "one-time runs",
        "unavailableFunds keep/redistribute",
        "closedMarket wait/last_close",
        "pricing policies (STRICT_MARKET_HOURS, EXTENDED_HOURS, ADAPTIVE, TWENTY_FOUR_SEVEN_VERIFIED)",
        "tradability (buy and sell quotes)",
        "catalog availability filters",
        "reconciliation",
      ],
    };
  });

  const representationTradability = (last: Tradability | null) => {
    const summary = tradabilitySummary(last);
    if (!last || !summary) return null;
    const { status: tradingStatus, ...rest } = summary;
    return { status: last.status, tradingStatus, ...rest };
  };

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
      const tokens = basket.items.filter((i) => i.token !== "cash").map((i) => i.token);
      // Each token at the share of the amount its weight gives it: what a batch of that size would buy of it.
      const share = new Map(basket.items.map((i) => [i.token, Math.max(0.01, Math.round(((req.body.amountUsd * i.weightBps) / 10_000) * 100) / 100)]));
      return startAssessment(basket.chain, tokens, (t) => [share.get(t)!]);
    },
  );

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
    async (req) => {
      // Tokens of one underlying share are grouped by its ticker (and ISIN where the issuer gives it): never treated as one asset,
      // each keeps its issuer, chain, multiplier and its own assessment.
      const q = req.query.query.trim().toUpperCase();
      // The tickers a company name stands for ("nvidia" is NVDA): their tokens belong to the group whatever a token's own name says.
      const tickers = new Set(stockTickersFor(req.query.query));
      const page = app.store.queryTokens(TokenQuery.parse({ q: req.query.query, assetClass: "stock", limit: 200, relevance: true }));
      const groups = new Map<string, AssetRepresentationGroup>();
      for (const t of page.items) {
        const stock = t.stock;
        if (!stock) continue;
        const ticker = stock.ticker.toUpperCase();
        if (!tickers.has(ticker) && q.length <= 6 && ticker !== q && !t.name.toUpperCase().includes(q)) continue;
        const g = groups.get(ticker) ?? { underlying: ticker, name: stockCompany(ticker), isin: stock.isin, representations: [] };
        g.isin ??= stock.isin;
        const last = lastTradability(app.store, t.chain, t.address);
        g.representations.push({
          chain: t.chain,
          address: normalizeAsset(t.chain, t.address),
          symbol: t.symbol,
          provider: stock.provider,
          multiplier: stock.multiplier,
          halted: stock.halted,
          liquidityUsd: t.market?.liquidityUsd ?? null,
          tradability: representationTradability(last),
        });
        groups.set(ticker, g);
      }
      return [...groups.values()];
    },
  );
}
