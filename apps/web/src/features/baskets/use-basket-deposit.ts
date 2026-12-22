import { useMemo } from "react";
import type { ChainKey, PlacementRequest } from "@diversify/shared";
import { useStrategies } from "@/hooks/use-strategies";
import { usesBasket } from "./basket-liquidity";
import { depositCoin } from "./by-chain";

/** Where this basket's money lands, when its strategies agree on one coin; undefined otherwise, and moving money is then not counted. */
export function useBasketDeposit(basketId: string | undefined, chain: ChainKey): PlacementRequest["deposit"] {
  const strategies = useStrategies().data;
  return useMemo(() => {
    const users = (strategies ?? []).filter((s) => basketId !== undefined && s.chain === chain && usesBasket(s, basketId));
    const coin = depositCoin(
      chain,
      users.map((s) => s.triggerAssets),
    );
    return coin && { chain, coin };
  }, [strategies, basketId, chain]);
}
