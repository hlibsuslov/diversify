import { CASH, itemChain, type ChainKey } from "@diversify/shared";
import type { Store, StrategyRow } from "../db/store.ts";
import { representations } from "./execution-mode.ts";

const basketIdsOf = (a: StrategyRow["allocation"]): string[] => (a.mode === "basket" ? [a.basketId] : a.basketIds);

/** Every token a strategy can buy: the items of all its baskets and their alternatives, per chain (a basket may span several). */
export function strategyTokens(store: Store, s: StrategyRow): Map<ChainKey, string[]> {
  const out = new Map<ChainKey, string[]>();
  for (const id of basketIdsOf(s.allocation)) {
    const basket = store.getBasket(id);
    if (!basket) continue;
    for (const item of basket.items) {
      if (item.token === CASH) continue;
      const chain = itemChain(item, basket);
      out.set(chain, [...(out.get(chain) ?? []), ...representations(item)]);
    }
  }
  return out;
}
