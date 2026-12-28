import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CLOSE_CONFIRMATION } from "@diversify/shared";
import type {
  ClosePotAction,
  FundingSource,
  SplitPreview,
  SplitPreviewRequest,
  Strategy,
  StrategyClosePreview,
  StrategyCloseResult,
  StrategyFundResult,
  StrategyInput,
  StrategyUpdate,
  StrategyReadiness,
} from "@diversify/shared";
import { turned } from "@/components/common/mascot-answers";
import { markOwn, runToast } from "@/features/live/own-actions";
import type { BatchPreview } from "@/lib/types";
import { api } from "@/lib/api";
import { qk, refreshAfterRemoval } from "@/lib/query-keys";

const fetchStrategies = () => api.get<Strategy[]>("/strategies");
const notArchived = (list: Strategy[]) => list.filter((s) => s.lifecycle !== "archived");
const archivedOnly = (list: Strategy[]) => list.filter((s) => s.lifecycle === "archived");

/** The strategies in use: an archived one is history only, kept out of every list, total and wallet grouping. */
export function useStrategies() {
  return useQuery({ queryKey: qk.strategies, queryFn: fetchStrategies, placeholderData: keepPreviousData, select: notArchived });
}

/** Closed and archived strategies: read-only, their history kept. */
export function useArchivedStrategies() {
  return useQuery({ queryKey: qk.strategies, queryFn: fetchStrategies, placeholderData: keepPreviousData, select: archivedOnly });
}

/** What closing a strategy would do: unsigned buys cancelled, the pot and where it can go, buys still settling. */
export function useClosePreview(strategyId: string | undefined) {
  return useQuery({
    queryKey: [...qk.strategies, "close-preview", strategyId],
    queryFn: () => api.get<StrategyClosePreview>(`/strategies/${strategyId}/close-preview`),
    enabled: strategyId !== undefined,
  });
}

export function useCloseStrategy() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "shrug" },
    mutationFn: ({ id, pot }: { id: string; pot: ClosePotAction }) =>
      api.post<StrategyCloseResult>(`/strategies/${id}/close`, { pot, confirm: CLOSE_CONFIRMATION }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.wallets }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}

/** A new strategy may leave the wallet to the server; an edit always names the one it has. */
type SaveInput = Omit<StrategyInput, "walletId"> & {
  walletId?: string;
  shareWallet?: boolean;
  laneTransfers?: boolean;
  laneWallets?: StrategyUpdate["laneWallets"];
};

export function useSaveStrategy() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true, answers: "nod" },
    mutationFn: ({ id, input }: { id?: string | undefined; input: SaveInput }) =>
      id ? api.put<Strategy>(`/strategies/${id}`, input) : api.post<Strategy>("/strategies", input),
    // Switching the basket of a running strategy can cancel unsigned buys and change what its results are compared with.
    // A new one took a wallet, so whose each wallet is changed too.
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.wallets }),
        qc.invalidateQueries({ queryKey: qk.overview }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.analyticsAll }),
      ]),
  });
}

export function useToggleStrategy() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: (v: { enabled: boolean }) => turned(v.enabled) },
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<Strategy>(`/strategies/${id}`, { enabled }),
    onMutate: ({ id, enabled }) => {
      qc.setQueryData<Strategy[]>(qk.strategies, (old) => old?.map((s) => (s.id === id ? { ...s, enabled } : s)));
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: qk.strategies }), qc.invalidateQueries({ queryKey: qk.overview })]),
  });
}

/** Owner only: "Moves between chains" for one strategy (ADR 0005). */
export function useLaneTransfers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.patch<Strategy>(`/strategies/${encodeURIComponent(id)}/lane-transfers`, { on }),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.strategies }),
  });
}

export function useDeleteStrategy() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "shrug" },
    mutationFn: (id: string) => api.delete<void>(`/strategies/${id}`),
    onSuccess: () => refreshAfterRemoval(qc),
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
    mutationFn: (id: string) => {
      markOwn(runToast(id));
      return api.post<unknown>(`/strategies/${id}/run-now`, {});
    },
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
    mutationFn: ({ id, ...body }: { id: string; asset: string; amount: string; runNow: boolean }) => {
      markOwn(runToast(id));
      return api.post<StrategyFundResult>(`/strategies/${id}/fund`, body);
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: ["strategies", "funding"] }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}
