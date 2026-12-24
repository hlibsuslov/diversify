import { withDollar, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { scheduleOf, type StrategyDraft } from "./strategy-draft";
import { scheduleBrief } from "./strategy-words";

/** The schedule in one line, for a schedule none of the When to buy choices matches. */
export function scheduleSummary(d: StrategyDraft): string {
  // The amount as it is typed, which may not be a number yet.
  if (d.scheduleMode === "threshold")
    return tNow("strategies.brief.atAmount", { amount: d.thresholdUsd.trim() === "" ? "?" : withDollar(normalizeDecimal(d.thresholdUsd)) });
  return scheduleBrief(scheduleOf(d));
}
