import type { ExecutionRow, Store } from "../db/store.ts";
import { isPotFunded } from "./settlement.ts";

/**
 * A stock buy through a hub asset ("USDC leg", Solana): JupiterZ market makers quote xStocks and Ondo tokens only against USDC, so a
 * pot in USDT reaches nothing but the thin AMM pools Metis finds. When converting first pays more (or the direct route fails a check
 * the route through the hub passes), the buy becomes its conversion:
 *
 *   1. The same execution buys the hub asset (USDT → USDC) to the wallet, never to the recipient (`params.convertFor` names the stock).
 *   2. Once it is confirmed, what it measurably received goes back to the strategy's pot as one credit, kept for that stock
 *      (credits.converted_from, unique per conversion: a restart can't credit it twice).
 *   3. The next batch buys the stock from that credit in one leg, through every check a buy has (independent price, premium, impact);
 *      if that buy is refused, its money stays kept for the stock in the hub asset, and the next attempt starts from there.
 *
 * Accounting: the conversion spends the pot's input like any buy; its output comes back as `convertedIn` of the hub asset in the
 * strategy's books (engine/reconcile.ts). Statistics and the daily caps leave conversions out (NOT_CONVERSION): the money is counted
 * once, when the stock is bought.
 */

/** The stock a conversion is for, or null for any other execution. */
export function conversionFor(e: Pick<ExecutionRow, "params">): string | null {
  return typeof e.params.convertFor === "string" ? e.params.convertFor : null;
}

/**
 * Credits what a confirmed conversion received back to its pot, kept for its stock. Call it in the database transaction that confirms
 * the conversion. `simulated`: a paper fill (nothing was swapped) gives test money, which only buys on paper. Safe to call again.
 */
export function creditConversion(store: Store, e: ExecutionRow, opts: { simulated: boolean }): boolean {
  const stock = conversionFor(e);
  if (!stock || e.status !== "confirmed" || !isPotFunded(e) || !e.assetOut || !e.actualOut) return false;
  const amount = BigInt(e.actualOut);
  if (amount <= 0n || !store.getStrategy(e.strategyId!)) return false;
  const legToken = typeof e.params.legToken === "string" ? e.params.legToken : stock;
  return store.addCredit({
    strategyId: e.strategyId!,
    walletId: e.walletId,
    depositId: null,
    asset: e.assetOut,
    amount: amount.toString(),
    note: `Converted for a stock buy (${e.route ?? "conversion"})`,
    simulated: opts.simulated || e.params.simulated === true,
    reservedFor: legToken,
    // The batch the stock's leg came from: the reservation is stale when that plan is (replan.ts).
    sourceBatchId: e.batchId,
    convertedFrom: e.id,
  });
}
