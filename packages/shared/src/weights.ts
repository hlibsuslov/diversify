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

/** A whole basket, in basis points. */
const WHOLE = 10_000;

export interface WeightLimits {
  /** The stablecoin share, taken off first. */
  cashBps: number;
  /** The most one token may have of the whole basket; null: no limit. */
  capBps: number | null;
  /** The least one token may have of it; null: no more than that every token has something. */
  floorBps: number | null;
}

const share = (bps: number) => `${bps / 100}%`;

/** Why no weights can keep these limits; null when some can. */
export function weightLimitsRefusal(tokens: number, { cashBps, capBps, floorBps }: WeightLimits): string | null {
  const total = WHOLE - cashBps;
  if (tokens === 0) return "There is no token to give a weight to";
  if (total < tokens) return `${share(cashBps)} in stablecoins leaves nothing for ${tokens} tokens`;
  if (capBps !== null && floorBps !== null && floorBps > capBps) return `The floor (${share(floorBps)}) is above the cap (${share(capBps)})`;
  if (capBps !== null && capBps * tokens < total)
    return `${tokens} tokens at most ${share(capBps)} each make ${share(capBps * tokens)}, less than the ${share(total)} to give out`;
  if (floorBps !== null && floorBps * tokens > total)
    return `${tokens} tokens at least ${share(floorBps)} each make ${share(floorBps * tokens)}, more than the ${share(total)} to give out`;
  return null;
}

/**
 * Weights in proportion to `values` (each above 0) that keep the limits and, with the stablecoin share, add up to exactly 10,000. A token
 * held at the cap or the floor passes the difference to the others in proportion. Null when no weights can (weightLimitsRefusal).
 */
export function weightsWithin(values: readonly number[], limits: WeightLimits): number[] | null {
  if (weightLimitsRefusal(values.length, limits) !== null || values.some((v) => !(v > 0 && Number.isFinite(v)))) return null;
  const total = WHOLE - limits.cashBps;
  const low = limits.floorBps ?? 1;
  const high = limits.capBps ?? total;
  const base = sum(values);
  const parts = values.map((v) => v / base);
  const at = (scale: number) => parts.map((p) => Math.min(high, Math.max(low, p * scale)));
  // The sum grows with the scale, straight between the points where a token leaves the floor or reaches the cap.
  const bends = parts.flatMap((p) => [low / p, high / p]).sort((a, b) => a - b);
  const end = Math.max(
    1,
    bends.findIndex((b) => sum(at(b)) >= total),
  );
  const [from, to] = [bends[end - 1]!, bends[end]!];
  const [less, more] = [sum(at(from)), sum(at(to))];
  const scale = more > less ? from + ((total - less) / (more - less)) * (to - from) : from;
  return distribute(at(Math.min(to, Math.max(from, scale))), total);
}
