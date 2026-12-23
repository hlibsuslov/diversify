import { CHAINS, type ChainKey } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";

/** One warning per strategy (and chain it buys on) while its wallet has no coin for fees; the coin coming back arms the next one. */
const keyOf = (strategyId: string, chain: ChainKey) => `no-gas-warned:${strategyId}:${chain}`;

export function warnNoGas(store: Store, bus: EventBus, strategyId: string, chain: ChainKey, reason: string): void {
  if (store.getKv(keyOf(strategyId, chain)) !== null) return;
  store.setKv(keyOf(strategyId, chain), { at: Date.now() });
  const name = store.getStrategy(strategyId)?.name ?? strategyId;
  bus.log("warn", "executor.no_gas", `${name}: ${reason}. Send a little ${CHAINS[chain].nativeSymbol} to its wallet; its buys wait until then.`, {
    strategyId,
    chain,
  });
}

export function clearNoGas(store: Store, strategyId: string, chain: ChainKey): void {
  if (store.getKv(keyOf(strategyId, chain)) !== null) store.setKv(keyOf(strategyId, chain), null);
}
