import { useQueries } from "@tanstack/react-query";
import type { SplitPreview } from "@diversify/shared";
import { useStrategies } from "@/hooks/use-strategies";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { typicalBatchUsd, usesBasket } from "./basket-liquidity";

/**
 * A typical batch of the strategies that buy this basket, to look at each token's liquidity at its share of it: the largest batch their
 * next buys are worked out for (the pot, or the average of the latest batches), else their smallest batch, else $100. The same
 * answers the basket's "what changes" note reads, so they come from the cache.
 */
export function useTypicalBatchUsd(basketId: string | undefined): number {
  const strategies = useStrategies().data ?? [];
  const users = basketId === undefined ? [] : strategies.filter((s) => usesBasket(s, basketId));
  const splits = useQueries({
    queries: users.map((s) => ({
      queryKey: [...qk.strategies, "next-split", s.id, null],
      queryFn: () => api.post<SplitPreview>(`/strategies/${s.id}/next-split`, {}),
      staleTime: 15_000,
      retry: false,
    })),
  });
  return typicalBatchUsd(
    strategies,
    basketId,
    splits.flatMap((q) => (q.data?.batchUsd ? [q.data.batchUsd] : [])),
  );
}
