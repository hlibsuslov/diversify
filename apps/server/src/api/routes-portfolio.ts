import { Portfolio, PortfolioAssetHistory, PortfolioAssetQuery, PortfolioQuery } from "@diversify/shared";
import type { App } from "../app.ts";
import { portfolio, portfolioAsset } from "../engine/portfolio.ts";
import type { ZodApi } from "./request.ts";

/**
 * Everything bought, over time (docs/PORTFOLIO.md). Reads only what is stored: no request to a provider or a chain.
 *
 *   GET /api/portfolio         positions per strategy and token, and the value and the money put in for every day
 *   GET /api/portfolio/asset   one asset of it: its days and every buy
 */
export function registerPortfolioRoutes(r: ZodApi, app: App): void {
  r.get("/api/portfolio", { schema: { querystring: PortfolioQuery, response: { 200: Portfolio } } }, async (req) => portfolio(app, req.query));

  r.get("/api/portfolio/asset", { schema: { querystring: PortfolioAssetQuery, response: { 200: PortfolioAssetHistory } } }, async (req) =>
    portfolioAsset(app, req.query),
  );
}
