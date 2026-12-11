import { publicExecution, type ExecutionRow, type Store, type StrategyRow } from "../db/store.ts";
import type { EventBus } from "./events.ts";
import { basketKeepsCash, basketTokens } from "./planner.ts";

/**
 * What an edit of a strategy's basket does to work already planned.
 *
 * A batch plans its buys the moment it spends the pot: asset, amount and split are written into the executions, so a
 * weight change never touches them and only the next batch uses the new weights. The one thing that has to be settled
 * is a buy that has not been signed yet for a token the strategy no longer lists: it is cancelled and its money goes back
 * to the pot, where the next batch spends it on the current basket. Anything signed (or being signed) finishes.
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
  const wanted = basketTokens(store, s);
  const cash = basketKeepsCash(store, s);
  const gone = store
    .executionsByStatus([...UNSIGNED])
    .filter((e) => e.strategyId === s.id && e.kind === "auto_buy" && e.assetOut !== null && !(e.params.cash === true ? cash : wanted.has(e.assetOut)));

  const cancelled: ExecutionRow[] = [];
  for (const e of gone) {
    const next = store.transaction(() => {
      // Conditional on the status read above: a step the engine took in between wins, and then nothing is returned.
      const simulated = e.params.simulated === true;
      const moved = store.transitionExecution(e.id, UNSIGNED, {
        status: "cancelled",
        error: `Cancelled: ${REMOVED_FROM_BASKET}${simulated ? "" : "; the money went back to the pot"}`,
        nextAttemptAt: 0,
      });
      // Money of a simulated deposit has nothing behind it: back in the pot it would read as real and spend the wallet's own balance.
      if (moved && !simulated) {
        store.addCredit({
          strategyId: s.id,
          walletId: moved.walletId,
          depositId: null,
          sourceExecutionId: moved.id,
          asset: moved.assetIn,
          amount: moved.amountIn,
          note: `Returned: ${REMOVED_FROM_BASKET}`,
        });
      }
      return moved;
    });
    if (!next) continue;
    bus.publish({ type: "execution", execution: publicExecution(next) });
    cancelled.push(next);
  }
  return cancelled;
}
