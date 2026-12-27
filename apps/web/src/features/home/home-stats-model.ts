import type { Analytics, ChainKey, Deposit, Portfolio, Strategy } from "@diversify/shared";
import { dash, formatUsd } from "@/lib/format";
import { getLocale, INTL_TAG } from "@/lib/i18n";

/**
 * The figures of Home's "Status and numbers" block, from what the server already sends: the daily rows of the analytics since the first buy, and
 * the deposits list. Every figure of a period is summed from the same days as its bars. Nothing is estimated or rounded before it is divided.
 */

const DAY_MS = 86_400_000;

export const PERIODS = ["7", "30", "90", "365", "all"] as const;
export type Period = (typeof PERIODS)[number];

type Daily = Analytics["daily"];

/** A day as the server names its daily rows: the UTC calendar day of `created_at`. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const msOf = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const plusDays = (day: string, n: number): string => utcDay(msOf(day) + n * DAY_MS);
const daysBetween = (from: string, to: string): number => Math.round((msOf(to) - msOf(from)) / DAY_MS) + 1;

export type BarUnit = "day" | "week" | "month";

export interface PurchaseBar {
  /** The first and the last day it sums. */
  from: string;
  to: string;
  /** Bought in it. */
  usd: number;
  /** Bought from the first buy to its end: the last bar has the all-time total. */
  total: number;
}

export interface PeriodStats {
  /** The first day of the period; of all time, the first one with a buy or a try. */
  from: string;
  buys: number;
  failed: number;
  volumeUsd: number;
  /** Percent of the finished buys that went through; null when nothing was tried. */
  successPct: number | null;
  avgFeeUsd: number | null;
  feeSharePct: number | null;
}

/** Percent of a 0 to 1 rate, to a tenth. 99.97% with a failure reads 99.9%, not 100%: rounding must not hide a failure. */
export function successPercent(rate: number | null, failed: number): number | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  const pct = Math.round(rate * 1000) / 10;
  return pct === 100 && failed > 0 ? 99.9 : pct;
}

/** The first and the last day of a period. The last is today, or later when the server's clock is ahead: nothing that was bought is left out. */
export function periodDays(daily: Daily, period: Period, now: number): { from: string; to: string } {
  const days = daily.map((d) => d.day);
  const to = days.reduce((last, day) => (day > last ? day : last), utcDay(now));
  if (period !== "all") return { from: plusDays(to, 1 - Number(period)), to };
  return { from: daily.filter((d) => d.buys + d.failed > 0).reduce((first, d) => (d.day < first ? d.day : first), to), to };
}

export function periodStats(daily: Daily, { from, to }: { from: string; to: string }): PeriodStats {
  const sum = { buys: 0, failed: 0, volume: 0, fees: 0 };
  for (const d of daily) {
    if (d.day < from || d.day > to) continue;
    sum.buys += d.buys;
    sum.failed += d.failed;
    sum.volume += d.volumeUsd;
    sum.fees += d.feesUsd;
  }
  const tries = sum.buys + sum.failed;
  return {
    from,
    buys: sum.buys,
    failed: sum.failed,
    volumeUsd: sum.volume,
    successPct: successPercent(tries > 0 ? sum.buys / tries : null, sum.failed),
    avgFeeUsd: sum.buys > 0 ? sum.fees / sum.buys : null,
    feeSharePct: sum.volume > 0 ? (sum.fees / sum.volume) * 100 : null,
  };
}

/** A month of days one by one, half a year by weeks, longer by months. */
const unitFor = (days: number): BarUnit => (days <= 31 ? "day" : days <= 182 ? "week" : "month");

/** The end of the bar that starts on `from`: weeks are counted back from the last day, so that only the first one can be short. */
function barEnd(from: string, last: string, unit: BarUnit): string {
  if (unit === "day") return from;
  if (unit === "week") return plusDays(from, (daysBetween(from, last) - 1) % 7);
  const [year, month] = from.split("-").map(Number) as [number, number];
  const end = utcDay(Date.UTC(year, month, 0));
  return end < last ? end : last;
}

/** What was bought in each day, week or month of the period. The server sends only days with executions: the others are bars of zero. */
export function purchaseBars(daily: Daily, days: { from: string; to: string }): { unit: BarUnit; bars: PurchaseBar[] } {
  // A history of a day or two is shown in its week, not as one wide bar.
  const week = plusDays(days.to, -6);
  const start = days.from < week ? days.from : week;
  const unit = unitFor(daysBetween(start, days.to));
  let total = daily.reduce((n, d) => (d.day < start ? n + d.volumeUsd : n), 0);
  const bars: PurchaseBar[] = [];
  for (let from = start; from <= days.to; ) {
    const to = barEnd(from, days.to, unit);
    const usd = daily.reduce((n, d) => (d.day >= from && d.day <= to ? n + d.volumeUsd : n), 0);
    total += usd;
    bars.push({ from, to, usd, total });
    from = plusDays(to, 1);
  }
  return { unit, bars };
}

export interface PeriodDeposits {
  count: number;
  usd: number;
  /** The list the server sent is capped and ends inside the period: both are floors. */
  more: boolean;
}

/** The owner's deposits since the start of the day `from`; null: all of them. */
export function periodDeposits(
  list: { items: Pick<Deposit, "status" | "detectedAt" | "usdValue" | "lane">[]; total: number },
  from: string | null,
): PeriodDeposits {
  const since = from === null ? Number.NEGATIVE_INFINITY : msOf(from);
  const inside = list.items.filter((d) => Date.parse(d.detectedAt) >= since);
  const own = inside.filter((d) => d.status !== "ignored" && !d.lane);
  return {
    count: own.length,
    usd: own.reduce((n, d) => n + (d.usdValue ?? 0), 0),
    more: list.total > list.items.length && inside.length === list.items.length,
  };
}

// ---------- the fee, the strategies ----------

/**
 * A fee per buy is usually a fraction of a cent, so below a dollar it is written in cents: "12¢", "0.4¢", "< 0.1¢".
 * One decimal under ten cents, whole cents above; a dollar or more stays in dollars. Never "0" for a fee that was paid.
 */
export function formatFeeCents(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return dash;
  const cents = Math.max(0, usd) * 100;
  if (cents >= 99.5) return formatUsd(usd);
  const sign = (text: string) => (getLocale() === "uk" ? `${text} ¢` : `${text}¢`);
  if (cents === 0) return sign("0");
  if (cents < 0.1) return `< ${sign(decimal(0.1, 1))}`;
  return sign(decimal(cents, cents < 9.95 ? 1 : 0));
}

function decimal(value: number, maxDigits: number): string {
  return new Intl.NumberFormat(INTL_TAG[getLocale()], { maximumFractionDigits: maxDigits }).format(value);
}

type StrategyLike = Pick<Strategy, "enabled" | "state">;

/** What matters first: strategies that are on, the one buying soonest at the top, then the fuller pot. */
export function orderStrategies<T extends StrategyLike>(list: readonly T[]): T[] {
  return [...list].sort(
    (a, b) =>
      Number(b.enabled) - Number(a.enabled) ||
      (a.state.nextRunAt ?? "￿").localeCompare(b.state.nextRunAt ?? "￿") ||
      (b.state.potUsd ?? 0) - (a.state.potUsd ?? 0),
  );
}

/** When the next timed buy of any running strategy is due, or null when none runs on a timer. */
export function soonestBuy(list: readonly StrategyLike[]): string | null {
  return list.reduce<string | null>((soonest, s) => {
    const at = s.enabled ? s.state.nextRunAt : null;
    return at && (soonest === null || at < soonest) ? at : soonest;
  }, null);
}

export interface HeldToken {
  chain: ChainKey;
  token: string;
  symbol: string;
  value: number;
}

/**
 * What is held of each token, the most valuable first: every buy since the beginning, on the chain it was made on, whichever
 * strategy (or hand) made it. From the portfolio, so Home and its page can't tell two stories.
 */
export function heldTokens(p: Pick<Portfolio, "assets" | "positions">): HeldToken[] {
  const symbols = new Map<string, string>(p.assets.flatMap((a) => a.tokens.map((t) => [`${t.chain}:${t.address}`, t.symbol] as const)));
  const names = new Map(p.assets.map((a) => [a.id, a.symbol]));
  const held = new Map<string, HeldToken>();
  for (const { assetId, chain, address, valueUsd } of p.positions) {
    if (valueUsd <= 0) continue;
    const key = `${chain}:${address}`;
    const before = held.get(key)?.value ?? 0;
    held.set(key, { chain, token: address, symbol: symbols.get(key) ?? names.get(assetId) ?? "?", value: before + valueUsd });
  }
  return [...held.values()].sort((a, b) => b.value - a.value);
}
