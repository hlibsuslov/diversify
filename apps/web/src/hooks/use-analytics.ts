import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Analytics } from "@diversify/shared";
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
