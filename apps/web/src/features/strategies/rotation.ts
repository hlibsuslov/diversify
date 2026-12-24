export type Period = "day" | "week" | "month";

const DAY = 86_400_000;

/** A month without the day (Feb 31) ends in the 1st of the next one, as the engine switches (engine/allocator.ts). */
const addMonths = (d: Date, n: number) =>
  new Date(
    Math.min(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate(), d.getUTCHours()),
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 1, d.getUTCHours()),
    ),
  );

/** Whole periods elapsed since the anchor; negative while the rotation has not started. */
export function periodsSince(anchor: Date, now: Date, period: Period): number {
  if (period === "day") return Math.floor((now.getTime() - anchor.getTime()) / DAY);
  if (period === "week") return Math.floor((now.getTime() - anchor.getTime()) / (7 * DAY));
  let m = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
  if (addMonths(anchor, m).getTime() > now.getTime()) m -= 1;
  return m;
}

/** Start of the k-th period after the anchor. */
export function periodStart(anchor: Date, k: number, period: Period): Date {
  if (period === "day") return new Date(anchor.getTime() + k * DAY);
  if (period === "week") return new Date(anchor.getTime() + k * 7 * DAY);
  return addMonths(anchor, k);
}

export interface RotationPosition {
  /** Index into the basket list of the active slot, or -1 before the start date. */
  current: number;
  next: number;
  nextSwitch: Date;
}

export function rotationPosition(anchor: Date, now: Date, period: Period, length: number): RotationPosition {
  const n = periodsSince(anchor, now, period);
  if (n < 0) return { current: -1, next: 0, nextSwitch: anchor };
  return { current: n % length, next: (n + 1) % length, nextSwitch: periodStart(anchor, n + 1, period) };
}
