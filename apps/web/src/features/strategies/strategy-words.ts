import { CHAINS, type Schedule, type Strategy } from "@accrue/shared";
import { formatPct, formatUsd } from "@/lib/format";
import { tNow } from "@/lib/i18n";

/** Index = JS weekday (0 is Sunday); the ids select the weekday messages. */
export const WEEKDAY_IDS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "Every day at 03:00 UTC", "Every Monday at 03:00 UTC". */
export function intervalPhrase(every: "hour" | "day" | "week", atUtc: string, weekday: number): string {
  if (every === "hour") return tNow("strategies.schedule.hourly");
  if (every === "day") return tNow("strategies.schedule.daily", { time: atUtc });
  const id = WEEKDAY_IDS[weekday];
  return id ? tNow(`strategies.schedule.weekly.${id}`, { time: atUtc }) : tNow("strategies.schedule.weeklyUnknown", { time: atUtc });
}

/** The schedule as a short phrase. */
export function scheduleWords(s: Schedule): string {
  if (s.mode === "per_deposit") return tNow("strategies.schedule.perDeposit");
  if (s.mode === "threshold") return tNow("strategies.schedule.threshold", { amount: formatUsd(s.minBatchUsd) });
  return intervalPhrase(s.every, s.atUtc, s.weekday);
}

/** What share of which deposits feeds the strategy. */
export function sourceWords(s: Strategy): string {
  const pct = s.percentBps / 100;
  const share = formatPct(pct, { digits: Number.isInteger(pct) ? 0 : 1 });
  if (s.triggerAssets.includes("*")) return tNow("strategies.words.shareOfEach", { share });
  const tokens = s.triggerAssets.filter((a) => a !== "native").length;
  const parts = [s.triggerAssets.includes("native") ? CHAINS[s.chain].nativeSymbol : null, tokens ? tNow.plural("strategies.words.tokens", tokens) : null].filter(Boolean);
  return tNow("strategies.words.shareOfAssets", { share, assets: parts.join(tNow("strategies.words.assetJoin")) });
}
