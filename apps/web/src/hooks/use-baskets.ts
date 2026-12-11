import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Basket, BasketChange, BasketInput } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useBaskets() {
  return useQuery({ queryKey: qk.baskets, queryFn: () => api.get<Basket[]>("/baskets") });
}

/** Edits of the baskets a strategy buys, newest first. Lives under the strategies key, so a saved strategy or basket refreshes it. */
export function useBasketChanges(strategyId: string) {
  return useQuery({
    queryKey: [...qk.strategies, "basket-changes", strategyId],
    queryFn: () => api.get<BasketChange[]>(`/strategies/${strategyId}/basket-changes`),
  });
}

export function useSaveBasket() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ id, input }: { id?: string | undefined; input: BasketInput }) =>
      id ? api.put<Basket>(`/baskets/${id}`, input) : api.post<Basket>("/baskets", input),
    // Strategies embed basket names and rotation state, so they refresh too. An edit can also cancel unsigned buys and return
    // their money to the pot, and it moves the targets that the results are compared with.
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.baskets }),
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.analyticsAll }),
      ]),
  });
}

export function useDeleteBasket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/baskets/${id}`),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.baskets }), qc.invalidateQueries({ queryKey: qk.strategies })]),
  });
}
