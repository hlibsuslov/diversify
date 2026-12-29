import { type CalendarSchedule, CHAIN_STABLES, CHAINS, NATIVE, normalizeAsset, type ChainKey, type Schedule, type Strategy } from "@diversify/shared";
import { laneAssets } from "@/features/wallets/address-takes";
import { formatPct, formatUsd, formatUsdWhole } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { zoneCity } from "./time-zones";

/** Index = JS weekday (0 is Sunday); the ids select the weekday messages. */
export const WEEKDAY_IDS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** "Every day at 03:00 UTC", "Every Monday at 03:00 UTC". */
export function intervalPhrase(every: "hour" | "day" | "week", atUtc: string, weekday: number): string {
  if (every === "hour") return tNow("strategies.schedule.hourly");
  if (every === "day") return tNow("strategies.schedule.daily", { time: atUtc });
  const id = WEEKDAY_IDS[weekday];
  return id ? tNow(`strategies.schedule.weekly.${id}`, { time: atUtc }) : tNow("strategies.schedule.weeklyUnknown", { time: atUtc });
}

/** Weeks start on Monday. */
export const fromMonday = (days: readonly number[]): number[] => [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** "Every day", "Mon, Thu", "Mon, Thu every 2 weeks", "Monthly: 1, 15, last day". */
function calendarDays(s: CalendarSchedule): string {
  const n = s.everyN ?? 1;
  if (s.every === "day") return n === 1 ? tNow("strategies.calendar.daily") : tNow.plural("strategies.calendar.everyDays", n);
  if (s.every === "month") {
    const days = [...(s.monthDays ?? [])].sort((a, b) => a - b).map((d) => (d === 31 ? tNow("strategies.calendar.lastDay") : String(d)));
    return tNow("strategies.calendar.monthly", { days: days.join(", ") || "?" });
  }
  const days = fromMonday(s.weekdays ?? []).map((d) => tNow(`strategies.weekdayShort.${WEEKDAY_IDS[d]!}`));
  const listed = days.join(", ") || "?";
  return n === 1 ? listed : tNow.plural("strategies.calendar.everyWeeks", n, { days: listed });
}

/** The days, then the times and their zone; more than `most` times are only counted. */
function calendarPhrase(s: CalendarSchedule, most: number): string {
  const days = calendarDays(s);
  if (s.times.length > most) return tNow.plural("strategies.calendar.manyTimes", s.times.length, { days });
  return tNow("strategies.calendar.phrase", { days, times: [...s.times].sort().join(", ") || "?", zone: zoneCity(s.timeZone) });
}

/** The schedule as a short phrase. */
export function scheduleWords(s: Schedule, perChain = false): string {
  if (s.mode === "per_deposit") return tNow("strategies.schedule.perDeposit");
  if (s.mode === "threshold")
    return tNow(perChain ? "strategies.schedule.thresholdPerChain" : "strategies.schedule.threshold", { amount: formatUsd(s.minBatchUsd) });
  if (s.mode === "calendar") return calendarPhrase(s, 6);
  return intervalPhrase(s.every, s.atUtc, s.weekday);
}

/** The schedule in two or three words, for a tile: "Each deposit", "Daily 03:00 UTC", "At $25". */
export function scheduleBrief(s: Schedule): string {
  if (s.mode === "per_deposit") return tNow("strategies.brief.eachDeposit");
  if (s.mode === "threshold")
    return tNow("strategies.brief.atAmount", { amount: Number.isInteger(s.minBatchUsd) ? formatUsdWhole(s.minBatchUsd) : formatUsd(s.minBatchUsd) });
  if (s.mode === "calendar") return calendarPhrase(s, 2);
  if (s.every === "hour") return tNow("strategies.brief.everyHour");
  if (s.every === "day") return tNow("strategies.brief.dailyAt", { time: s.atUtc });
  const id = WEEKDAY_IDS[s.weekday];
  return tNow("strategies.brief.weeklyAt", { day: id ? tNow(`strategies.weekdayShort.${id}`) : tNow("strategies.brief.weekFallback"), time: s.atUtc });
}

/** What pays for a strategy's buys, read from its `triggerAssets`. */
export interface PayingWith {
  /** "*" is listed: any token pays; the native coin only when it is listed too. */
  any: boolean;
  /** The chain's coin is listed, so it is spent on buys (otherwise it is kept for fees). */
  native: boolean;
  /** Symbols of the chain's own stablecoins in the list. */
  stables: string[];
  /** Listed tokens that are not one of those stablecoins. */
  others: number;
}

export function payingWith(chain: ChainKey | undefined, assets: readonly string[]): PayingWith {
  const tokens = new Set(assets.filter((a) => a !== "*" && a !== NATIVE).map((a) => (chain ? normalizeAsset(chain, a) : a)));
  const stables = (chain ? CHAIN_STABLES[chain] : []).filter((s) => tokens.has(s.address)).map((s) => s.symbol);
  return { any: assets.includes("*"), native: assets.includes(NATIVE), stables, others: tokens.size - stables.length };
}

/**
 * The listed assets as one phrase: stablecoins by name, then the other tokens as a count, then the native coin
 * ("USDC + USDT", "USDC + 2 other tokens + ETH"). `tokens` words the count; `other` says something is named before it.
 */
export function payingList(p: PayingWith, nativeLabel: string, tokens: (count: number, other: boolean) => string, join: string): string {
  const parts = [...p.stables];
  if (p.others > 0) parts.push(tokens(p.others, p.stables.length > 0 || p.native));
  if (p.native) parts.push(nativeLabel);
  return parts.join(join);
}

/** What share of which deposits feeds a strategy on a chain ("25% of USDC + USDT deposits"). */
export function depositWords(chain: ChainKey, pct: number, assets: readonly string[], usesLanes = false): string {
  const share = formatPct(pct, { digits: Number.isInteger(pct) ? 0 : 1 });
  const symbol = CHAINS[chain].nativeSymbol;
  const paying = payingWith(chain, usesLanes ? laneAssets({ chain, triggerAssets: [...assets] }, chain) : assets);
  if (paying.any) return tNow(paying.native ? "strategies.words.shareOfEvery" : "strategies.words.shareOfAnyToken", { share, symbol });
  const list = payingList(
    paying,
    symbol,
    (n, other) => tNow.plural(other ? "strategies.words.otherTokens" : "strategies.words.tokens", n),
    tNow("strategies.words.assetJoin"),
  );
  return tNow("strategies.words.shareOfAssets", { share, assets: list || tNow("strategies.summary.noAssets") });
}

/** What share of which deposits feeds the strategy. */
export const sourceWords = (s: Strategy): string => depositWords(s.chain, s.percentBps / 100, s.triggerAssets, s.lanes.length > 0);
