import type { Analytics, Deposit } from "@diversify/shared";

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

export function periodDeposits(list: { items: Pick<Deposit, "status" | "detectedAt" | "usdValue">[]; total: number }, now: number): PeriodDeposits {
  const since = now - PERIOD_DAYS * DAY_MS;
  const recent = list.items.filter((d) => d.status !== "ignored" && Date.parse(d.detectedAt) >= since);
  return {
    count: recent.length,
    usd: recent.reduce((n, d) => n + (d.usdValue ?? 0), 0),
    more: list.total > list.items.length && recent.length === list.items.length,
  };
}
