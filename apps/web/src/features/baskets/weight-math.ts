import { CASH } from "@diversify/shared";

/**
 * Basket weights are integers in basis points and always add up to exactly 10,000 (100%). Setting a weight pins that row:
 * the rows not pinned make room for it, in proportion to their shares, so a split typed row by row (40, then 30, then
 * 20) stays as typed. Only when the unpinned rows can't make room does the row pinned longest ago give way, and that
 * row is unpinned. Adding and removing rows works the same way.
 */
export const TOTAL = 10_000;

/** A new stablecoin share starts at 10% (or less, when the basket is split into more than ten rows). */
const CASH_SHARE = 1_000;

/** One row of the basket editor. */
export interface WeightRow {
  /** Token address, CASH for the share kept in stablecoins, or "" until a token is chosen. */
  token: string;
  bps: number;
  /** Order in which the user pinned this row (a growing counter), 0 when the row is free to make room for others. */
  pinned: number;
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

export const allocated = (rows: readonly WeightRow[]): number => sum(rows.map((r) => r.bps));

/** Every row has a share (the sum is 100% by construction): the only state that can be saved. */
export const isComplete = (rows: readonly WeightRow[]): boolean => rows.length > 0 && allocated(rows) === TOTAL && rows.every((r) => r.bps > 0);

/** A typed or dragged weight as whole bps between 0 and 100%. */
export const clampBps = (bps: number): number => (Number.isFinite(bps) ? Math.min(TOTAL, Math.max(0, Math.round(bps))) : 0);

/**
 * Split `total` over the entries in proportion to their values, in whole units (largest remainder). Entries at 0 stay
 * at 0 unless every entry is 0, in which case the total is split equally.
 */
export function distribute(values: readonly number[], total: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const base = sum(values);
  if (base <= 0) return distribute(new Array<number>(n).fill(1), total);
  const raw = values.map((v) => (v / base) * total);
  const out = raw.map(Math.floor);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0, diff = total - sum(out); diff > 0; k++, diff--) out[order[k % n]!.i]! += 1;
  return out;
}

export function equalWeights(n: number): number[] {
  return distribute(new Array<number>(n).fill(1), TOTAL);
}

const nextStamp = (rows: readonly WeightRow[]) => Math.max(0, ...rows.map((r) => r.pinned)) + 1;

/**
 * Give row `index` exactly `bps` and bring the sum back to 100% with the other rows. The free rows take the change in
 * proportion to their shares. Pinned rows keep theirs, unless there is no free row or the free rows can't shrink
 * enough: then the pins give way one at a time, the one pinned longest ago first, each by only as much as is needed,
 * and a pin that gives way is freed. `pin` is the stamp the row gets (0 leaves it free).
 */
function place(rows: readonly WeightRow[], index: number, bps: number, pin: number): WeightRow[] {
  if (rows.length === 1) return [{ ...rows[0]!, bps: TOTAL, pinned: pin }];
  const value = clampBps(bps);
  const next = rows.map((r, i) => (i === index ? { ...r, bps: value, pinned: pin } : { ...r }));
  const others = next.filter((_, i) => i !== index);
  const free = others.filter((r) => r.pinned === 0);
  const pinned = others.filter((r) => r.pinned > 0).sort((a, b) => a.pinned - b.pinned);
  const freeSum = sum(free.map((r) => r.bps));
  let change = TOTAL - value - sum(others.map((r) => r.bps));

  if (change >= 0 || freeSum + change >= 0) {
    // The free rows take the whole change; with none, the oldest pin takes it and is freed.
    const takers = free.length > 0 ? free : pinned.slice(0, 1);
    const shares = distribute(
      takers.map((r) => r.bps),
      sum(takers.map((r) => r.bps)) + change,
    );
    takers.forEach((r, k) => Object.assign(r, { bps: shares[k], pinned: 0 }));
    return next;
  }
  // Shrinking by more than the free rows hold: they go to 0, then the pins give way one at a time, oldest first.
  change += freeSum;
  for (const r of free) r.bps = 0;
  for (const r of pinned) {
    if (change === 0) break;
    const take = Math.min(r.bps, -change);
    if (take === 0) continue;
    Object.assign(r, { bps: r.bps - take, pinned: 0 });
    change += take;
  }
  return next;
}

/** The user sets one row, by its box or its slider: it gets exactly that and is pinned; the rest make room. */
export function setWeight(rows: readonly WeightRow[], index: number, bps: number): WeightRow[] {
  return place(rows, index, bps, nextStamp(rows));
}

/** Pin a row at its share, or free it to make room for the others again. */
export function togglePin(rows: readonly WeightRow[], index: number): WeightRow[] {
  const stamp = nextStamp(rows);
  return rows.map((r, i) => (i === index ? { ...r, pinned: r.pinned > 0 ? 0 : stamp } : r));
}

/**
 * A new row gets an equal share of the new total (a stablecoin row 10%), and the free rows make room for it. The new
 * row itself is not pinned.
 */
export function addRow(rows: readonly WeightRow[], token: string): WeightRow[] {
  const grown = [...rows, { token, bps: 0, pinned: 0 }];
  const share = Math.round(TOTAL / grown.length);
  return place(grown, grown.length - 1, token === CASH ? Math.min(CASH_SHARE, share) : share, 0);
}

/** A removed row's share goes to the free rows, in proportion; when every row left is pinned, the oldest pin takes it. */
export function removeRow(rows: readonly WeightRow[], index: number): WeightRow[] {
  const left = rows.filter((_, i) => i !== index);
  if (left.length === 0) return left;
  const free = left.flatMap((r, i) => (r.pinned === 0 ? [i] : []));
  if (free.length === 0) {
    const oldest = left.reduce((a, r, i) => (r.pinned < left[a]!.pinned ? i : a), 0);
    return left.map((r, i) => (i === oldest ? { ...r, bps: r.bps + (TOTAL - allocated(left)), pinned: 0 } : r));
  }
  const kept = sum(left.filter((r) => r.pinned > 0).map((r) => r.bps));
  const shares = distribute(
    free.map((i) => left[i]!.bps),
    TOTAL - kept,
  );
  return left.map((r, i) => (r.pinned === 0 ? { ...r, bps: shares[free.indexOf(i)]! } : r));
}

/** Split equally: every row the same share, and nothing pinned any more. */
export function splitEqually(rows: readonly WeightRow[]): WeightRow[] {
  const equal = equalWeights(rows.length);
  return rows.map((r, i) => ({ ...r, bps: equal[i]!, pinned: 0 }));
}
