import { CASH } from "@diversify/shared";

/**
 * Basket weights are integers in basis points. A basket is saved only when they add up to exactly 10,000 (100%), but
 * while it is being edited the sum is free: an edit changes its own row and nothing else, and the sum is brought back
 * to 100% only by a button the user presses (fill the rest, scale, split equally, keep the rest in stablecoins).
 */
export const TOTAL = 10_000;

/** One row of the basket editor. */
export interface WeightRow {
  /** Token address, CASH for the share kept in stablecoins, or "" until a token is chosen. */
  token: string;
  bps: number;
  /** Order of the user's last edit of this row in this session (a growing counter), 0 if not set by hand. */
  edited: number;
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

export const allocated = (rows: readonly WeightRow[]): number => sum(rows.map((r) => r.bps));

/** What is still to be allocated; negative when the rows add up to more than 100%. */
export const remainder = (rows: readonly WeightRow[]): number => TOTAL - allocated(rows);

/** Exactly 100%, and every row has a share: the only state that can be saved. */
export const isComplete = (rows: readonly WeightRow[]): boolean => remainder(rows) === 0 && rows.every((r) => r.bps > 0);

/** A typed or dragged weight as whole bps between 0 and 100%. */
export const clampBps = (bps: number): number => (Number.isFinite(bps) ? Math.min(TOTAL, Math.max(0, Math.round(bps))) : 0);

/**
 * Scale values proportionally to a new total (largest remainder). An entry at 0 stays at 0; any other entry keeps at
 * least 1, so a share the user gave never disappears. All zeros split the total equally.
 */
function scaleTo(values: readonly number[], total: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const base = sum(values);
  if (base <= 0) return scaleTo(new Array<number>(n).fill(1), total);
  const raw = values.map((v) => (v / base) * total);
  const out = raw.map((r, i) => (values[i]! > 0 ? Math.max(1, Math.floor(r)) : 0));
  let diff = total - sum(out);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .filter(({ i }) => values[i]! > 0)
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; diff > 0; k++, diff--) out[order[k % order.length]!.i]! += 1;
  // The minimum of 1 can overshoot; shave the largest entries.
  while (diff < 0) {
    const big = out.indexOf(Math.max(...out));
    if (out[big]! <= 1) break;
    out[big]! -= 1;
    diff++;
  }
  return out;
}

export function equalWeights(n: number): number[] {
  return scaleTo(
    Array.from({ length: n }, () => 1),
    TOTAL,
  );
}

/** The user sets one row, by its box or its slider: only that row changes. */
export function setWeight(rows: readonly WeightRow[], index: number, bps: number): WeightRow[] {
  const stamp = Math.max(0, ...rows.map((r) => r.edited)) + 1;
  return rows.map((r, i) => (i === index ? { ...r, bps: clampBps(bps), edited: stamp } : r));
}

/** A new row takes what is left, if anything is; otherwise it starts empty and waits for a share. */
export function addRow(rows: readonly WeightRow[], token: string): WeightRow[] {
  return [...rows, { token, bps: Math.max(0, remainder(rows)), edited: 0 }];
}

/** A removed row's share becomes "left": it is not spread over the other rows. */
export function removeRow(rows: readonly WeightRow[], index: number): WeightRow[] {
  return rows.filter((_, i) => i !== index);
}

/**
 * Fill the rest: what is left goes equally to the token rows the user has not set, or, when every token row is set, to
 * the one set last. Indivisible bps go one each to the first of those rows. The stablecoin share is filled only by
 * `keepRestInCash`, so the two buttons never do the same thing.
 */
export function fillRest(rows: readonly WeightRow[]): WeightRow[] {
  const rest = remainder(rows);
  const tokens = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.token !== CASH);
  if (rest <= 0 || tokens.length === 0) return [...rows];
  const untouched = tokens.filter(({ r }) => r.edited === 0);
  const targets = untouched.length > 0 ? untouched : [tokens.reduce((a, b) => (b.r.edited > a.r.edited ? b : a))];
  const each = Math.floor(rest / targets.length);
  const extra = rest - each * targets.length;
  const add = new Map(targets.map(({ i }, k) => [i, each + (k < extra ? 1 : 0)]));
  return rows.map((r, i) => (add.has(i) ? { ...r, bps: r.bps + add.get(i)! } : r));
}

/** Scale to 100%: every row in proportion to its share now. */
export function scaleTo100(rows: readonly WeightRow[]): WeightRow[] {
  const scaled = scaleTo(
    rows.map((r) => r.bps),
    TOTAL,
  );
  return rows.map((r, i) => ({ ...r, bps: scaled[i]! }));
}

/** Split equally: every row the same share. The button set every row, so none counts as set by hand any more. */
export function splitEqually(rows: readonly WeightRow[]): WeightRow[] {
  const equal = equalWeights(rows.length);
  return rows.map((r, i) => ({ ...r, bps: equal[i]!, edited: 0 }));
}

/** Keep the rest in stablecoins: what is left goes to the stablecoin share, which is added if the basket has none. */
export function keepRestInCash(rows: readonly WeightRow[]): WeightRow[] {
  const rest = remainder(rows);
  if (rest <= 0) return [...rows];
  const cash = rows.findIndex((r) => r.token === CASH);
  return cash < 0 ? addRow(rows, CASH) : rows.map((r, i) => (i === cash ? { ...r, bps: r.bps + rest } : r));
}
