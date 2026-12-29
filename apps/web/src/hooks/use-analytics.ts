import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Analytics, AnalyticsDaily } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export type AnalyticsRange = Analytics["range"];

export function useAnalytics(range: AnalyticsRange, includePaper: boolean) {
  const params = { range, includePaper };
  return useQuery({
    queryKey: qk.analytics(params),
    queryFn: ({ signal }) => api.get<Analytics>("/analytics", params, signal),
    placeholderData: keepPreviousData,
  });
}

/** Home's figures, day by day since the beginning, real trades or test ones, never both. Every block cuts its period from it. */
export function useAnalyticsDaily() {
  return useQuery({ queryKey: qk.analyticsDaily, queryFn: ({ signal }) => api.get<AnalyticsDaily>("/analytics/daily", undefined, signal) });
}
