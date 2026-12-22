import { useQuery } from "@tanstack/react-query";
import { CASH, itemChain, type Basket, type LiquidityAnswer } from "@diversify/shared";
import { liquidityTokens } from "@/hooks/use-liquidity";
import { useStrategies } from "@/hooks/use-strategies";
import { useTokenLookups } from "@/hooks/use-tokens";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { basketFacts } from "./basket-facts";
import { classMix } from "./stock-mix-note";
import { useTypicalBatchUsd } from "./use-typical-batch";

/**
 * One basket's facts for the table. Each asset's liquidity is read at its share of a typical buy; reading never queues a
 * measurement (the editor does that), so an asset never measured stays "not measured".
 */
export function useBasketFacts(basket: Basket) {
  const strategies = useStrategies();
  const batchUsd = useTypicalBatchUsd(basket.id);
  const refs = basket.items
    .filter((i) => i.token !== CASH)
    .map((i) => ({ chain: itemChain(i, basket), address: i.token, buyUsd: (batchUsd * i.weightBps) / 10_000 }));
  const lookups = useTokenLookups(refs);
  const { tokens } = lookups;
  const asked = liquidityTokens(refs);
  const liquidity = useQuery({
    queryKey: [...qk.liquidity(asked), "lookup"],
    queryFn: () => api.post<LiquidityAnswer>("/liquidity", { tokens: asked, check: false }),
    enabled: asked.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  return {
    ...basketFacts(basket, tokens, liquidity.data?.profiles ?? [], strategies.data ?? [], batchUsd),
    mix: tokens.length > 0 ? classMix(tokens) : null,
    batchUsd,
    /** Some of it couldn't be read: the row says so instead of looking healthy. */
    failed: lookups.failed.length > 0 || liquidity.isError,
    retry: () => {
      lookups.retry();
      if (liquidity.isError) void liquidity.refetch();
    },
    costsFailed: liquidity.isError && !liquidity.data,
    /** Until the strategies are in, "no strategy" would be a guess. */
    usersKnown: strategies.data !== undefined,
  };
}
export type BasketFactsView = ReturnType<typeof useBasketFacts>;
