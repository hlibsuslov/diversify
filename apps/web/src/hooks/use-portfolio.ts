import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Portfolio, PortfolioAssetHistory, PortfolioMode } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export interface PortfolioScope {
  /** Left out: real trades when there are any. */
  mode?: PortfolioMode | undefined;
  strategyId?: string | undefined;
}

export function usePortfolio(scope: PortfolioScope) {
  return useQuery({
    queryKey: qk.portfolio(scope),
    queryFn: ({ signal }) => api.get<Portfolio>("/portfolio", { ...scope }, signal),
    placeholderData: keepPreviousData,
  });
}

export function usePortfolioAsset(id: string, scope: PortfolioScope) {
  return useQuery({
    queryKey: qk.portfolio({ ...scope, id }),
    queryFn: ({ signal }) => api.get<PortfolioAssetHistory>("/portfolio/asset", { ...scope, id }, signal),
  });
}
