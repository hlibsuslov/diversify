import { useQuery } from "@tanstack/react-query";
import type { ErrorReport } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** The errors of the last 30 days: which strategies they hit and what can be done (one strategy's when it is named). */
export function useErrorReport(strategyId?: string) {
  return useQuery({
    queryKey: qk.errors(strategyId ?? null),
    queryFn: ({ signal }) => api.get<ErrorReport>("/errors", { strategyId }, signal),
    // A panel ahead of its server, or a slow read: the pages that show this work without it.
    meta: { silent: true },
    staleTime: 60_000,
  });
}
