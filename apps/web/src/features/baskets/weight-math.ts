import { CASH, MAX_ALTERNATIVES, type ChainKey } from "@diversify/shared";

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
  /** Logical baskets: other tokens of the chain for the same thing, bought in place of `token` while it can't be bought. */
  alternatives?: string[];
  /**
   * The chain `token` is on when it is not the basket's own (chain lanes). Left out: the basket's chain, never the chain itself, so
   * a token is a chain and an address and the same address on two chains is two rows.
   */
  chain?: ChainKey;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a row holds, as one key: the address, and the chain when it is not the basket's own. */
export const rowKey = (row: Pick<WeightRow, "token" | "chain">): string => (row.chain ? `${row.chain}:${row.token}` : row.token);

/** Every token the basket lists, as an item or as an alternative, on every chain: a token can be listed once per chain. */
export const listedTokens = (rows: readonly WeightRow[]): string[] => rows.flatMap((r) => (r.token ? [r.token, ...(r.alternatives ?? [])] : []));

/** The tokens listed on one chain (`undefined`: the basket's own), as items or as alternatives. */
export const listedOn = (rows: readonly WeightRow[], chain: ChainKey | undefined): string[] => listedTokens(rows.filter((r) => r.chain === chain));

/**
 * Adds `token` to the alternatives of row `index`. Refused (null) for the stablecoin share, a row still waiting for its token,
 * a token the basket already lists on that chain (as an item or an alternative), or a row that holds as many as are allowed.
 * An alternative is on its item's chain.
 */
export function addAlternative(rows: readonly WeightRow[], index: number, token: string): WeightRow[] | null {
  const row = rows[index];
  if (!row || !row.token || row.token === CASH || !token || token === CASH) return null;
  if (listedOn(rows, row.chain).some((t) => same(t, token))) return null;
  if ((row.alternatives?.length ?? 0) >= MAX_ALTERNATIVES) return null;
  return rows.map((r, i) => (i === index ? { ...r, alternatives: [...(r.alternatives ?? []), token] } : r));
}

export function removeAlternative(rows: readonly WeightRow[], index: number, token: string): WeightRow[] {
  return rows.map((r, i) => {
    if (i !== index || !r.alternatives) return r;
    const { alternatives, ...rest } = r;
    const left = alternatives.filter((t) => !same(t, token));
    return left.length ? { ...rest, alternatives: left } : rest;
  });
}

/** A row's own token changed: what it listed as alternatives stays, except a token that has just become the item itself. */
export function replaceToken(rows: readonly WeightRow[], index: number, token: string): WeightRow[] {
  return rows.map((r, i) => {
    if (i !== index) return r;
    const left = (r.alternatives ?? []).filter((t) => !same(t, token));
    const { alternatives: _before, ...rest } = r;
    return left.length ? { ...rest, token, alternatives: left } : { ...rest, token };
  });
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
export function addRow(rows: readonly WeightRow[], token: string, chain?: ChainKey): WeightRow[] {
  const grown = [...rows, { token, bps: 0, pinned: 0, ...(chain && { chain }) }];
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
