import { marketPhaseAt, policyBuyMode, type MarketPhase, type PolicyBuyMode, type PricingPolicy, type ReferenceCoverage } from "@diversify/shared";

/**
 * A pricing policy drawn as one strip: a trading day in New York time (pre-market, the session, after-hours, the night) and the
 * weekend, each part as wide as it is long (the weekend drawn short) and filled by what the policy does then: buys checked against
 * the share price, buys at the DEX price, or waits. A marker shows where the market is now.
 */
export const SCHEDULE: readonly { phase: MarketPhase; hours: number }[] = [
  { phase: "pre", hours: 5.5 },
  { phase: "regular", hours: 6.5 },
  { phase: "post", hours: 4 },
  { phase: "overnight", hours: 8 },
  { phase: "closed", hours: 6 },
];

const TOTAL = SCHEDULE.reduce((sum, s) => sum + s.hours, 0);

export interface ScheduleSegment {
  phase: MarketPhase;
  /** Share of the strip, 0..1. */
  width: number;
  mode: PolicyBuyMode;
}

export function scheduleOf(policy: PricingPolicy, coverage: ReferenceCoverage): ScheduleSegment[] {
  return SCHEDULE.map((s) => ({ phase: s.phase, width: s.hours / TOTAL, mode: policyBuyMode(policy, s.phase, coverage) }));
}

const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function nyMinutes(at: Date): number {
  const p = Object.fromEntries(NY.formatToParts(at).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}

/** Where on the strip the market is at `at`, 0..1: the part of the day it is in, and how far into that part. */
export function nowOnSchedule(at: Date): number {
  const phase = marketPhaseAt(at);
  const m = nyMinutes(at);
  const into = (start: number, length: number) => Math.min(1, Math.max(0, ((m - start + 1440) % 1440) / length));
  const fraction: Record<MarketPhase, number> = {
    pre: into(4 * 60, 330),
    regular: into(9 * 60 + 30, 390),
    post: into(16 * 60, 240),
    overnight: into(20 * 60, 480),
    closed: 0.5,
  };
  let offset = 0;
  for (const s of SCHEDULE) {
    if (s.phase === phase) return (offset + s.hours * fraction[phase]) / TOTAL;
    offset += s.hours;
  }
  return 0;
}
