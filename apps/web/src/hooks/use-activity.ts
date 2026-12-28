import { markOwn } from "@/features/live/own-actions";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActivityTrace, Deposit, DepositSplit, Execution, ExecutionStatus, ChainKey } from "@diversify/shared";
import type { Answers } from "@/components/common/mascot-answers";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { ExecutionKind, Page } from "@/lib/types";

export interface DepositFilters {
  chain?: ChainKey | undefined;
  walletId?: string | undefined;
  limit: number;
  offset: number;
}

export interface ExecutionFilters {
  status?: ExecutionStatus | undefined;
  kind?: ExecutionKind | undefined;
  chain?: ChainKey | undefined;
  strategyId?: string | undefined;
  walletId?: string | undefined;
  limit: number;
  offset: number;
}

export function useDeposits(filters: DepositFilters, opts: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: opts.enabled ?? true,
    queryKey: qk.deposits(filters),
    queryFn: ({ signal }) => api.get<Page<Deposit>>("/deposits", { ...filters }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useExecutions(filters: ExecutionFilters, opts: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: opts.enabled ?? true,
    queryKey: qk.executions(filters),
    queryFn: ({ signal }) => api.get<Page<Execution>>("/executions", { ...filters }, signal),
    placeholderData: keepPreviousData,
  });
}

function useExecutionsMutation<V, R>(fn: (v: V) => Promise<R>, answers?: Answers<V>) {
  const qc = useQueryClient();
  return useMutation({
    meta: { ...(answers && { answers: answers as Answers }) },
    mutationFn: fn,
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
        qc.invalidateQueries({ queryKey: qk.analyticsAll }),
        // A cancelled or released buy changes its strategy's pot.
        qc.invalidateQueries({ queryKey: qk.strategies, exact: true }),
      ]),
  });
}

export type ExecutionAction = "retry" | "cancel" | "release";
/** Money sent on gets no applause: the pop-up says that it goes on. */
export const useExecutionAction = () =>
  useExecutionsMutation(
    (v: { id: string; action: ExecutionAction }) => api.post(`/executions/${v.id}/${v.action}`),
    ({ action }) => (action === "cancel" ? "shrug" : null),
  );
export const useReleaseAll = () => useExecutionsMutation(() => api.post<{ count: number }>("/executions/release-all"));
export const useCancelHeld = () => useExecutionsMutation(() => api.post<{ count: number }>("/executions/cancel-held"));

export function useSimulateDeposit() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (v: { walletId: string; asset: string; amount: string }) => {
      markOwn("simulate");
      return api.post<Deposit>("/deposits/simulate", v);
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.depositsAll }),
        qc.invalidateQueries({ queryKey: qk.analyticsDaily }),
        qc.invalidateQueries({ queryKey: qk.activityFeedAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}

/** One batch's path of money, loaded when its row is opened. `id` is a batch, one of its buys, or a forward. */
export function useActivityTrace(id: string, opts: { enabled: boolean }) {
  return useQuery({
    enabled: opts.enabled,
    queryKey: qk.activityTrace(id),
    queryFn: ({ signal }) => api.get<ActivityTrace>(`/activity/trace/${encodeURIComponent(id)}`, undefined, signal),
  });
}

/** What became of a deposit, strategy by strategy (its share, each lane's part and where each part stands). */
export function useDepositSplit(id: string) {
  return useQuery({
    queryKey: qk.depositSplit(id),
    queryFn: ({ signal }) => api.get<DepositSplit>(`/deposits/${encodeURIComponent(id)}/split`, undefined, signal),
  });
}
