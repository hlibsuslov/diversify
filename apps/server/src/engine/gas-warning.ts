import { CHAINS, type ChainKey, NATIVE } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";
import { coinText } from "./coin-text.ts";
import { feeReserve } from "./fee-coin.ts";

/** One warning per strategy (and chain it buys on) while its wallet has no coin for fees; the coin coming back arms the next one. */
const keyOf = (strategyId: string, chain: ChainKey) => `no-gas-warned:${strategyId}:${chain}`;

export function warnNoGas(store: Store, bus: EventBus, strategyId: string, chain: ChainKey, reason: string): void {
  if (store.getKv(keyOf(strategyId, chain)) !== null) return;
  store.setKv(keyOf(strategyId, chain), { at: Date.now() });
  const s = store.getStrategy(strategyId);
  const lane = s && store.lanesOf(s).find((l) => l.chain === chain);
  const address = store.getWallet(lane?.walletId ?? s?.walletId ?? "")?.address ?? "?";
  const coin = CHAINS[chain].nativeSymbol;
  const send = coinText(store, chain, NATIVE, feeReserve(store, chain));
  // A refill is a swap and pays a fee itself, so from (nearly) nothing only the owner can start it.
  bus.log(
    "warn",
    "executor.no_gas",
    `${s?.name ?? strategyId}: ${reason}. Send at least ${send} to ${address}; its buys wait until then, and the engine can't buy the first ${coin} itself.`,
    { strategyId, chain },
  );
}

export function clearNoGas(store: Store, strategyId: string, chain: ChainKey): void {
  if (store.getKv(keyOf(strategyId, chain)) !== null) store.setKv(keyOf(strategyId, chain), null);
}
