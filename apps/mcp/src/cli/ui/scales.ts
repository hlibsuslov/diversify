/**
 * What is easier shown on a line than typed: a level with an order, a share, a sum. The stops are where the arrows halt, not limits: any
 * number the schema takes can still be typed. Limits and defaults are the schema's own.
 */
export interface Scale {
  stops: readonly number[];
  unit: "%" | "$" | "";
  /** Where it stands when nothing is set yet. */
  start: number;
  /** Stops passed by ↑ and ↓. */
  jump: number;
}

const upTo = (max: number, step: number): number[] => Array.from({ length: max / step + 1 }, (_, i) => i * step);
const USD = [1, 5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000];
const usd = (start: number, zero = false): Scale => ({ stops: zero ? [0, ...USD] : USD, unit: "$", start, jump: 3 });
const pct = (stops: readonly number[], start: number, jump = 2): Scale => ({ stops, unit: "%", start, jump });
const SLIPPAGE = [0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5];
const IMPACT = [0.5, 1, 1.5, 2, 3, 4, 5, 7.5, 10];
const FEE = [0.5, 1, 1.5, 2, 3, 5, 10];

/** By field; in the unit a person reads (percent, never basis points). */
const SCALES: Record<string, Scale> = {
  percentBps: pct(upTo(100, 1), 50, 10),
  catchUpBps: pct(upTo(100, 5), 0),
  slippageBps: pct(SLIPPAGE, 1),
  maxSlippageBps: pct(SLIPPAGE, 1.5),
  maxPriceImpactBps: pct(IMPACT, 3),
  maxImpactBps: pct(IMPACT, 3),
  maxFeePct: pct(FEE, 2),
  maxLegFeePct: pct(FEE, 2),
  amountUsd: usd(100),
  buyUsd: usd(100),
  depositUsd: usd(100),
  minBatchUsd: usd(10),
  minDepositUsd: usd(10),
  minTradeUsd: usd(5),
  maxTradeUsd: usd(100),
  dailyCapUsd: usd(100),
  globalMaxTradeUsd: usd(100),
  globalDailyCapUsd: usd(100),
  // What a key may spend: starts at nothing.
  dailyUsd: usd(0, true),
  days: { stops: [1, 3, 7, 14, 30, 60, 90], unit: "", start: 30, jump: 2 },
  limit: { stops: [5, 10, 20, 30, 50, 100], unit: "", start: 20, jump: 2 },
  retryMinutes: { stops: [5, 10, 15, 30, 60, 120, 360], unit: "", start: 30, jump: 2 },
};
export const scaleOf = (field: string | undefined): Scale | null => (field !== undefined && Object.hasOwn(SCALES, field) ? SCALES[field]! : null);

export const inUnit = (n: number, unit: Scale["unit"]): string => (unit === "$" ? `$${n.toLocaleString("en-US")}` : `${n}${unit}`);

/** Words that stand in an order, least first, with what the two ends mean. */
const LEVELS: Record<string, { order: readonly string[]; ends?: readonly [string, string] }> = {
  maxRisk: { order: ["low", "medium", "high"], ends: ["safer", "more tokens"] },
  feeLevel: { order: ["economy", "standard", "fast"], ends: ["cheaper", "sooner"] },
  speed: { order: ["standard", "fast"], ends: ["cheaper", "sooner"] },
  scope: { order: ["read", "control", "admin", "full"], ends: ["may do less", "may do more"] },
  range: { order: ["7d", "30d", "90d", "all"] },
  period: { order: ["7d", "30d", "90d", "365d", "all"] },
  level: { order: ["debug", "info", "warn", "error"], ends: ["everything", "only the worst"] },
};
/** The levels of a field, when they are exactly the words its schema takes: a new word is never left out unseen. */
export function levelsOf(field: string | undefined, words: readonly unknown[]): { order: readonly string[]; ends?: readonly [string, string] } | null {
  const known = field !== undefined && Object.hasOwn(LEVELS, field) ? LEVELS[field]! : null;
  return known && known.order.length === words.length && words.every((w) => known.order.includes(String(w))) ? known : null;
}

/** Every field with a line of its own: a test looks for one that no command has any more. */
export const SCALED = [...Object.keys(SCALES), ...Object.keys(LEVELS)];
