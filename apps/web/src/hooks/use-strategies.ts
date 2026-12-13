import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FundingSource, SplitPreview, SplitPreviewRequest, Strategy, StrategyFundResult, StrategyInput, StrategyReadiness } from "@diversify/shared";
import type { BatchPreview } from "@/lib/types";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useStrategies() {
  return useQuery({ queryKey: qk.strategies, queryFn: () => api.get<Strategy[]>("/strategies"), placeholderData: keepPreviousData });
}

export function useSaveStrategy() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ id, input }: { id?: string | undefined; input: StrategyInput }) =>
      id ? api.put<Strategy>(`/strategies/${id}`, input) : api.post<Strategy>("/strategies", input),
    // Switching the basket of a running strategy can cancel unsigned buys and change what its results are compared with.
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.overview }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.analyticsAll }),
      ]),
  });
}

export function useToggleStrategy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<Strategy>(`/strategies/${id}`, { enabled }),
    onMutate: ({ id, enabled }) => {
      qc.setQueryData<Strategy[]>(qk.strategies, (old) => old?.map((s) => (s.id === id ? { ...s, enabled } : s)));
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: qk.strategies }), qc.invalidateQueries({ queryKey: qk.overview })]),
  });
}

export function useDeleteStrategy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/strategies/${id}`),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.strategies }), qc.invalidateQueries({ queryKey: qk.overview })]),
  });
}

/** What the next batch would buy right now, with live quotes. */
export function useStrategyPreview() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (id: string) => api.post<BatchPreview>(`/strategies/${id}/preview`, {}),
  });
}

/**
 * What the next buys would be with what the strategy holds now, without quotes; with `basket`, one of its baskets as it is
 * about to be saved. Under the strategies key, so a saved strategy or basket refreshes it.
 */
export function useNextSplit(strategyId: string | null, basket?: SplitPreviewRequest["basket"]) {
  return useQuery({
    queryKey: [...qk.strategies, "next-split", strategyId, basket ?? null],
    queryFn: () => api.post<SplitPreview>(`/strategies/${strategyId}/next-split`, basket ? { basket } : {}),
    enabled: Boolean(strategyId),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

/** Spend the pot now instead of waiting for the schedule. */
export function useRunNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<unknown>(`/strategies/${id}/run-now`, {}),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}

/** Where each basket token stands for the next batch (ready, waiting and why), refreshed every minute. Reads only: no quotes. */
export function useStrategyReadiness(strategyId: string) {
  return useQuery({
    queryKey: [...qk.strategies, "readiness", strategyId],
    queryFn: () => api.get<StrategyReadiness>(`/strategies/${strategyId}/readiness`),
    refetchInterval: 60_000,
  });
}

export function useFunding(strategyId: string | null) {
  return useQuery({
    queryKey: ["strategies", "funding", strategyId],
    queryFn: () => api.get<FundingSource[]>(`/strategies/${strategyId}/funding`),
    enabled: Boolean(strategyId),
    staleTime: 5_000,
  });
}

export function useFundStrategy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; asset: string; amount: string; runNow: boolean }) =>
      api.post<StrategyFundResult>(`/strategies/${id}/fund`, body),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: ["strategies", "funding"] }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}
