import { withDollar, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { WEEKDAY_IDS } from "./strategy-words";

/** The schedule in one line, for a schedule none of the When to buy choices matches. */

const filled = (v: string) => v.trim() !== "";
const usd = (v: string) => withDollar(normalizeDecimal(v));

export function scheduleSummary(d: StrategyDraft): string {
  if (d.scheduleMode === "per_deposit") return tNow("strategies.brief.eachDeposit");
  if (d.scheduleMode === "threshold") return tNow("strategies.brief.atAmount", { amount: filled(d.thresholdUsd) ? usd(d.thresholdUsd) : "?" });
  if (d.every === "hour") return tNow("strategies.brief.everyHour");
  if (d.every === "day") return tNow("strategies.brief.dailyAt", { time: d.atUtc });
  const id = WEEKDAY_IDS[Number(d.weekday)];
  return tNow("strategies.brief.weeklyAt", { day: id ? tNow(`strategies.weekdayShort.${id}`) : tNow("strategies.brief.weekFallback"), time: d.atUtc });
}
