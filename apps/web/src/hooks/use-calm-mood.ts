import type { Mood } from "@diversify/shared/mascot";
import { useOverview } from "./use-overview";

/** What the mascot does where there is nothing yet: at rest while it is the owner's turn, waiting once a strategy is on and the engine's turn. */
export function useCalmMood(): Mood {
  return (useOverview().data?.counts.activeStrategies ?? 0) > 0 ? "wait" : "rest";
}
