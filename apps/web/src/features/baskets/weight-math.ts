/** Basket weights are integers in basis points that always add up to exactly 10,000 (100%). */
export const TOTAL = 10_000;

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Scale values proportionally to a new total (largest remainder), keeping every entry at 1 or more. */
export function scaleTo(values: number[], total: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return [total];
  const base = sum(values);
  const raw = values.map((v) => (base > 0 ? (v / base) * total : total / n));
  const out = raw.map((r) => Math.max(1, Math.floor(r)));
  let diff = total - sum(out);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; diff > 0; k++, diff--) out[order[k % n]!.i]! += 1;
  // Minimum-of-1 clamping can overshoot; shave the largest entries.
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

/** Set one weight; the others rescale proportionally so the sum stays at 100%. */
export function setWeight(weights: number[], index: number, next: number): number[] {
  const n = weights.length;
  if (n === 1) return [TOTAL];
  const target = Math.min(TOTAL - (n - 1), Math.max(1, Math.round(next)));
  const others = weights.filter((_, i) => i !== index);
  const scaled = scaleTo(others, TOTAL - target);
  let k = 0;
  return weights.map((_, i) => (i === index ? target : scaled[k++]!));
}

/** Append a token at an equal share and shrink the others to make room. */
export function addWeight(weights: number[]): number[] {
  const share = Math.floor(TOTAL / (weights.length + 1));
  return [...scaleTo(weights, TOTAL - share), share];
}

export function removeWeight(weights: number[], index: number): number[] {
  return scaleTo(
    weights.filter((_, i) => i !== index),
    TOTAL,
  );
}
