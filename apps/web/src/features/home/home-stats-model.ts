import type { Analytics, ChainKey, Deposit, Portfolio, Strategy } from "@diversify/shared";
import { dash, formatUsd } from "@/lib/format";
import { getLocale, INTL_TAG } from "@/lib/i18n";

/**
 * The figures of Home's "Status and numbers" block, from what the server already sends: the 30-day analytics (daily
 * rows and totals) and the deposits list. Nothing is estimated or rounded before it is divided.
 */

const DAY_MS = 86_400_000;
export const PERIOD_DAYS = 30;

export interface PeriodStats {
  buys: number;
  failed: number;
  volumeUsd: number;
  /** The server's own rate: confirmed buys over confirmed plus failed. Null when nothing was tried. */
  successRate: number | null;
  /** Whole percent to show; never 100 while something failed, never a number when nothing was tried. */
  successPct: number | null;
  avgFeeUsd: number | null;
  feeSharePct: number | null;
}

/** Whole percent of a 0–1 rate. 99.6% with a failure reads 99%, not 100%: rounding must not hide a failure. */
export function successPercent(rate: number | null, failed: number): number | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  const pct = Math.round(rate * 100);
  return pct === 100 && failed > 0 ? 99 : pct;
}

export function periodStats(a: Analytics): PeriodStats {
  const sums = a.daily.reduce((n, d) => ({ buys: n.buys + d.buys, volume: n.volume + d.volumeUsd, failed: n.failed + d.failed }), {
    buys: 0,
    volume: 0,
    failed: 0,
  });
  return {
    buys: sums.buys,
    failed: sums.failed,
    volumeUsd: sums.volume,
    successRate: a.totals.successRate,
    successPct: successPercent(a.totals.successRate, sums.failed),
    avgFeeUsd: sums.buys > 0 ? a.totals.feesUsd / sums.buys : null,
    feeSharePct: sums.volume > 0 ? (a.totals.feesUsd / sums.volume) * 100 : null,
  };
}

export interface PeriodDeposits {
  count: number;
  usd: number;
  /** The list the server sent is capped and full of recent rows: the count is a floor. */
  more: boolean;
}

export function periodDeposits(list: { items: Pick<Deposit, "status" | "detectedAt" | "usdValue" | "lane">[]; total: number }, now: number): PeriodDeposits {
  const since = now - PERIOD_DAYS * DAY_MS;
  const recent = list.items.filter((d) => d.status !== "ignored" && !d.lane && Date.parse(d.detectedAt) >= since);
  return {
    count: recent.length,
    usd: recent.reduce((n, d) => n + (d.usdValue ?? 0), 0),
    more: list.total > list.items.length && recent.length === list.items.length,
  };
}

// ---------- the hero chart, the fee bars, the strategies ----------

/** Today as the server names its daily rows: the UTC calendar day of `created_at`. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The `days` calendar days that end on `today`, oldest first ("2026-12-01" …). */
export function lastDays(today: string, days: number = PERIOD_DAYS): string[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => utcDay(end - (days - 1 - i) * DAY_MS));
}

export interface BoughtPoint {
  day: string;
  /** Bought on that day. */
  usd: number;
  /** Bought from the first buy to the end of that day: the last point is the all-time total. */
  total: number;
}

/**
 * The running total of everything bought, one point per day for the last `days` days. The server only sends days that
 * had executions, so the days in between are filled in as zero; what was bought before the window is the starting level.
 */
export function boughtSeries(daily: Analytics["daily"], today: string, days: number = PERIOD_DAYS): BoughtPoint[] {
  const window = lastDays(today, days);
  const first = window[0] ?? today;
  const byDay = new Map<string, number>();
  let total = 0;
  for (const d of daily) {
    if (d.day > today) continue;
    if (d.day < first) total += d.volumeUsd;
    else byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.volumeUsd);
  }
  return window.map((day) => {
    const usd = byDay.get(day) ?? 0;
    total += usd;
    return { day, usd, total };
  });
}

/** Network fee per confirmed buy for each of the last `days` days; null on a day without buys (nothing to average). */
export function feePerBuySeries(daily: Analytics["daily"], today: string, days: number = PERIOD_DAYS): (number | null)[] {
  const byDay = new Map(daily.map((d) => [d.day, d]));
  return lastDays(today, days).map((day) => {
    const d = byDay.get(day);
    return d && d.buys > 0 ? d.feesUsd / d.buys : null;
  });
}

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
