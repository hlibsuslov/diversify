import { z } from "zod";
import { BaseUnits, Strategy, StrategyLifecycle } from "./api.ts";

const Id = z.string().min(1);

/** What happens to a closing strategy's pot (money not yet spent). Bought tokens are never sold: they stay in the wallet. */
export const ClosePotAction = z.discriminatedUnion("action", [
  /** The money stays in the wallet, no longer set aside for any strategy: the owner can withdraw it or fund another strategy. */
  z.strictObject({ action: z.literal("release") }),
  /** Moved to another open strategy on the same wallet (nothing moves on chain: the money is already there). */
  z.strictObject({ action: z.literal("transfer"), strategyId: Id }),
]);
export type ClosePotAction = z.infer<typeof ClosePotAction>;

export const CLOSE_CONFIRMATION = "CLOSE STRATEGY";

export const StrategyCloseRequest = z.strictObject({
  pot: ClosePotAction,
  /** Must be exactly CLOSE_CONFIRMATION: closing can't be undone. */
  confirm: z.string(),
});
export type StrategyCloseRequest = z.infer<typeof StrategyCloseRequest>;

export const StrategyClosePreview = z.object({
  strategyId: Id,
  name: z.string(),
  lifecycle: StrategyLifecycle,
  /** Whether it can be closed now; if not, `blockers` say why. */
  closable: z.boolean(),
  blockers: z.array(z.object({ code: z.string(), message: z.string(), nextAction: z.string() })),
  /** The pot that would be released or transferred (open credits, kept-for-token money included). */
  pot: z.array(z.object({ asset: z.string(), symbol: z.string().nullable(), amount: BaseUnits, simulated: z.boolean() })),
  /** Buys not signed yet: cancelled on close, their money back in the pot first. */
  cancellable: z.array(z.object({ executionId: Id, asset: z.string(), status: z.string() })),
  /** Buys already signed or sent: they settle on chain; what comes back follows the pot action. */
  unsettled: z.array(z.object({ executionId: Id, asset: z.string(), status: z.string(), txHash: z.string().nullable() })),
  /** Open strategies on the same wallet the pot can go to. */
  transferTargets: z.array(z.object({ strategyId: Id, name: z.string() })),
  /** One-time runs prepared or confirmed and not executed: superseded on close. */
  openRuns: z.number().int(),
  /** Tokens bought stay in the wallet; closing sells nothing. */
  note: z.string(),
});
export type StrategyClosePreview = z.infer<typeof StrategyClosePreview>;

export const StrategyCloseResult = z.object({
  strategy: Strategy,
  /** Unsigned buys cancelled (their money went back to the pot first). */
  cancelled: z.number().int(),
  /** Pot credits released or transferred. */
  moved: z.number().int(),
  /** One-time runs that were prepared or confirmed and are now superseded. */
  supersededRuns: z.number().int(),
});
export type StrategyCloseResult = z.infer<typeof StrategyCloseResult>;
