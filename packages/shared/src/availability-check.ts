import { z } from "zod";
import { ChainKey } from "./chains.ts";
import { LiquidityStep } from "./liquidity.ts";
import { MeasureWait } from "./placement.ts";
import { TradabilitySummary } from "./trading-status.ts";

/**
 * A person asks about one token: can it be bought now, and sold back. `quick` asks at one buy (DEFAULT_BUY_USD, or the smallest order of
 * the token's own venue) and only for what decides that; `full` measures the liquidity ladder, each size readable as it is answered.
 * Quotes only, nothing is traded.
 */
export const AvailabilityDepth = z.enum(["quick", "full"]);
export type AvailabilityDepth = z.infer<typeof AvailabilityDepth>;

export const AvailabilityCheckRequest = z.strictObject({ depth: AvailabilityDepth.default("quick") });
export type AvailabilityCheckRequest = z.input<typeof AvailabilityCheckRequest>;

export const AvailabilityCheck = z.object({
  chain: ChainKey,
  address: z.string(),
  depth: AvailabilityDepth,
  /**
   * idle: nobody asked lately. waiting: asked, nothing quoted yet (`wait` says why, or null while it is only its turn). running: being
   * quoted. done: answered in the last minutes, and asking again quotes nothing. failed: ended without a whole answer (`wait` says what
   * was in the way; null: the venue didn't answer); nothing known before was lost.
   */
  state: z.enum(["idle", "waiting", "running", "done", "failed"]),
  wait: MeasureWait.nullable(),
  /** The sizes answered so far by a full check that is running or ended without all of them. */
  steps: z.array(LiquidityStep),
  /** What the token's last check says, as GET /api/tokens gives it; null: never checked. */
  availability: TradabilitySummary.nullable(),
});
export type AvailabilityCheck = z.infer<typeof AvailabilityCheck>;
