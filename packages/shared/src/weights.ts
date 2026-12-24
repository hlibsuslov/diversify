const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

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
