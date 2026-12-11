import type { Allocation, Schedule } from "@diversify/shared";

/**
 * Pure planning math for batches: which basket is active, when a schedule fires, and how a pot is
 * split across basket tokens. No I/O here so every rule is unit-tested.
 */

const PERIOD_MS = { day: 86_400_000, week: 7 * 86_400_000 } as const;

/** Rotation slot for `now`: floor(periods since anchor) mod n. Months are calendar months (UTC). */
export function activeBasket(allocation: Allocation, now: Date): { basketId: string; nextSwitchAt: Date | null } {
  if (allocation.mode === "basket") return { basketId: allocation.basketId, nextSwitchAt: null };
  const anchor = new Date(allocation.anchor);
  const n = allocation.basketIds.length;
  let slot: number;
  let nextSwitchAt: Date;
  if (allocation.period === "month") {
    const months = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
    const elapsed = now.getUTCDate() < anchor.getUTCDate() ? months - 1 : months;
    slot = elapsed;
    nextSwitchAt = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + elapsed + 1, anchor.getUTCDate()));
  } else {
    const len = PERIOD_MS[allocation.period];
    const elapsed = Math.floor((now.getTime() - anchor.getTime()) / len);
    slot = elapsed;
    nextSwitchAt = new Date(anchor.getTime() + (elapsed + 1) * len);
  }
  const index = ((slot % n) + n) % n; // before the anchor counts backwards, still a valid slot
  return { basketId: allocation.basketIds[index]!, nextSwitchAt };
}

/** Next scheduled run strictly after `after` (interval schedules only). */
export function nextIntervalRun(schedule: Extract<Schedule, { mode: "interval" }>, after: Date): Date {
  const [hh, mm] = schedule.atUtc.split(":").map(Number) as [number, number];
  if (schedule.every === "hour") {
    const d = new Date(after);
    d.setUTCMinutes(mm, 0, 0);
    if (d <= after) d.setUTCHours(d.getUTCHours() + 1);
    return d;
  }
  const d = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), hh, mm));
  if (schedule.every === "day") {
    if (d <= after) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
  const delta = (schedule.weekday - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + delta);
  if (d <= after) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

/** Whether an interval schedule is due: a run time passed since the last batch (or since creation). */
export function intervalDue(schedule: Extract<Schedule, { mode: "interval" }>, lastRun: Date, now: Date): boolean {
  return nextIntervalRun(schedule, lastRun) <= now;
}

export interface Leg {
  token: string;
  /** Share of the batch in bps (sums to 10000 across legs). */
  shareBps: number;
  targetWeightBps: number;
  /** Current weight of this token in the strategy's holdings, bps; null without holdings value. */
  currentWeightBps: number | null;
}

/**
 * Splits a batch of `batchUsd` across basket items.
 * - weights: by target weight.
 * - drift: buy-only rebalancing. Target value after the buy is w·(H+B); each token's deficit is
 *   max(0, w·(H+B) − h). The batch goes to deficits proportionally (all of it when the deficits
 *   exceed the batch). Falls back to weights without holdings data.
 * Then keeps the `maxAssets` largest legs and drops legs under `minLegUsd`, renormalising.
 */
export function splitBatch(input: {
  items: { token: string; weightBps: number }[];
  mode: "weights" | "drift";
  /** USD value of what this strategy holds per token (bought so far). Missing = 0. */
  holdingsUsd: Map<string, number> | null;
  batchUsd: number | null;
  maxAssets: number;
  minLegUsd: number | null;
}): Leg[] {
  const { items } = input;
  const holdings = input.holdingsUsd;
  const totalHeld = holdings ? items.reduce((s, i) => s + (holdings.get(i.token) ?? 0), 0) : 0;
  const current = (token: string) => (holdings && totalHeld > 0 ? Math.round(((holdings.get(token) ?? 0) / totalHeld) * 10_000) : null);

  let raw: { token: string; score: number }[];
  if (input.mode === "drift" && holdings && input.batchUsd !== null && input.batchUsd > 0) {
    const after = totalHeld + input.batchUsd;
    raw = items.map((i) => ({ token: i.token, score: Math.max(0, (i.weightBps / 10_000) * after - (holdings.get(i.token) ?? 0)) }));
    if (raw.every((r) => r.score <= 0)) raw = items.map((i) => ({ token: i.token, score: i.weightBps }));
  } else {
    raw = items.map((i) => ({ token: i.token, score: i.weightBps }));
  }

  raw = raw
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, input.maxAssets));
  if (input.minLegUsd !== null && input.batchUsd !== null) {
    // Drop the smallest legs until every remaining leg clears the minimum (always keep one).
    while (raw.length > 1) {
      const sum = raw.reduce((s, r) => s + r.score, 0);
      const smallest = raw[raw.length - 1]!;
      if ((smallest.score / sum) * input.batchUsd >= input.minLegUsd) break;
      raw.pop();
    }
  }
  const sum = raw.reduce((s, r) => s + r.score, 0);
  const legs = raw.map((r) => ({
    token: r.token,
    shareBps: Math.floor((r.score / sum) * 10_000),
    targetWeightBps: items.find((i) => i.token === r.token)!.weightBps,
    currentWeightBps: current(r.token),
  }));
  // Rounding remainder goes to the largest leg so shares sum to exactly 10000.
  const remainder = 10_000 - legs.reduce((s, l) => s + l.shareBps, 0);
  if (legs[0]) legs[0].shareBps += remainder;
  return legs;
}

/** Splits an integer amount by leg shares; the last leg takes the remainder so nothing is lost. */
export function splitAmount(amount: bigint, legs: { shareBps: number }[]): bigint[] {
  const parts = legs.map((l) => (amount * BigInt(l.shareBps)) / 10_000n);
  const used = parts.reduce((s, p) => s + p, 0n);
  if (parts.length) parts[parts.length - 1]! += amount - used;
  return parts;
}
