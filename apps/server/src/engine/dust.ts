import type { Store, StrategyRow } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";

/**
 * A deposit worth less than the strategy's minDepositUsd (dust, spam transfers) is set aside for good, every part of it: what the lane
 * it landed on would spend, what is owed to other lanes (the lane funder would bridge it and the lane would spend it on arrival) and
 * the stablecoin share. Whoever sees one part first (a lane's scheduler, the lane funder) takes them all, so the order doesn't matter.
 * An unknown value is never dust. Returns whether the deposit was dust; one log line when it set something aside.
 */
export function setAsideDust(
  store: Store,
  bus: Pick<EventBus, "log">,
  s: Pick<StrategyRow, "id" | "name" | "minDepositUsd">,
  depositId: string,
  usd: number | null,
): boolean {
  if (s.minDepositUsd === null || usd === null || usd >= s.minDepositUsd) return false;
  if (store.ignoreDepositCredits(depositId, s.id) > 0) {
    bus.log("info", "scheduler.dust", `${s.name}: deposit of $${usd.toFixed(2)} ignored (below $${s.minDepositUsd})`, { strategyId: s.id, depositId });
  }
  return true;
}
