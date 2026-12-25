import type { FeeLevel } from "../chains/types.ts";
import type { SeenFee } from "../db/store.ts";

/**
 * What a strategy's own swaps were built to pay (Store.seenSwapFees), as a plan uses it. On a chain whose transaction names its whole fee (Solana), the fee
 * limit is held to the transaction that is signed (Executor.guardBuiltFee), so a plan may count what swaps really paid where that is
 * less than the estimate, which is read on another, busier route. A swap the limit refused is remembered too: the plan that follows
 * must not make the same buy again.
 */
/** How long a fee that was seen counts: as long as a route's gas does (Store.GAS_SEEN_FOR_MS). */
export const FEE_SEEN_FOR_MS = 6 * 3_600_000;
/**
 * How long a refused fee holds the plan up, above the estimate too. While it does, a buy that small is not planned again; after it, one
 * build tells whether the route is still that dear. A choice, not a measurement.
 */
export const FEE_REFUSED_FOR_MS = 3_600_000;
/** Paid swaps a lower plan needs: one cheap swap proves nothing about the next. */
export const FEE_SEEN_MIN = 3;
/** Room for the next swap to cost more than the dearest seen (fees.ts PLAN_FEE_ROOM), in percent. */
const ROOM_PCT = 125n;

const withRoom = (fee: bigint): bigint => (fee * ROOM_PCT + 99n) / 100n;

/**
 * The swap fee a plan and the check before a build count, native base units. The dearest swap seen in 6 hours with room for a quarter
 * more, where at least three were paid and that is below the estimate; the estimate otherwise. Never below a fee that was refused in
 * the last hour (with the same room). Nothing seen: the estimate as it is. The estimate is always asked for: a plan is never made of
 * memory alone.
 */
export function plannedSwapFee(estimate: bigint, seen: readonly SeenFee[], level: FeeLevel, now = Date.now()): bigint {
  const recent = seen.filter((s) => s.level === level && s.fee > 0n && now - s.at < FEE_SEEN_FOR_MS && (s.paid || s.refused));
  const largest = (of: readonly SeenFee[]) => of.reduce((m, s) => (s.fee > m ? s.fee : m), 0n);
  const learned = recent.filter((s) => s.paid).length >= FEE_SEEN_MIN ? withRoom(largest(recent)) : null;
  const base = learned !== null && learned < estimate ? learned : estimate;
  const refused = largest(recent.filter((s) => s.refused && now - s.at < FEE_REFUSED_FOR_MS));
  return refused > 0n && withRoom(refused) > base ? withRoom(refused) : base;
}
