import type { ChainKey } from "@diversify/shared";
import { publicExecution, type ExecutionRow, type Store, type StrategyRow } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";
import { basketKeepsCash, basketTokens } from "./planner.ts";
import { settleUnspent } from "./settlement.ts";

/**
 * What an edit of a strategy's basket does to work already planned.
 *
 * A batch plans its buys the moment it spends the pot: asset, amount and split are written into the executions. A buy not
 * signed yet for a token the strategy no longer lists is cancelled here, with that reason, and its money goes back to the pot.
 * Every other unsigned buy planned with the old tokens or weights is then retired by replan.ts, so the next batch spends the
 * pot on the basket as it is now. Anything signed (or being signed) finishes.
 */

/** Before signing; the same states an operator's cancel is allowed in. From "simulated" the engine owns the trade. */
const UNSIGNED = ["pending", "quoted", "held"] as const;

export const REMOVED_FROM_BASKET = "removed from the basket";

/**
 * Cancels the strategy's unsigned buys of tokens none of its baskets list any more (every rotation slot counts), and
 * returns each one's money to the pot. Safe to repeat: the credit is unique per execution (credits_returned), so a leg that was
 * already deferred to the pot by the engine, or returned by an earlier call, is never paid back twice.
 */
export function returnRemovedLegs(store: Store, bus: EventBus, s: StrategyRow): ExecutionRow[] {
  // A token is an address on a chain: a buy is judged against the tokens of the chain it was made on.
  const listed = new Map<ChainKey, Set<string>>();
  const wanted = (chain: ChainKey): Set<string> => {
    const known = listed.get(chain) ?? basketTokens(store, s, chain);
    listed.set(chain, known);
    return known;
  };
  const cash = basketKeepsCash(store, s);
  const gone = store
    .executionsByStatus([...UNSIGNED])
    .filter((e) => e.strategyId === s.id && e.kind === "auto_buy" && e.assetOut !== null && !(e.params.cash === true ? cash : wanted(e.chain).has(e.assetOut)));

  const cancelled: ExecutionRow[] = [];
  for (const e of gone) {
    const next = store.transaction(() => {
      // Conditional on the status read above: a step the engine took in between wins, and then nothing is returned.
      const moved = store.transitionExecution(e.id, UNSIGNED, {
        status: "cancelled",
        error: `Cancelled: ${REMOVED_FROM_BASKET}; the money went back to the pot`,
        nextAttemptAt: 0,
      });
      // Money of a simulated deposit goes back as simulated money (credits.simulated): it never reads as real.
      if (moved) settleUnspent(store, moved, REMOVED_FROM_BASKET);
      return moved;
    });
    if (!next) continue;
    bus.publish({ type: "execution", execution: publicExecution(next) });
    cancelled.push(next);
  }
  return cancelled;
}
