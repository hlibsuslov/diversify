import type { TraceSource } from "@diversify/shared";

/** One line of what funded a batch: a source as it is, or several returns of the same asset folded into one. */
export type SourceLine =
  | { kind: "one"; source: TraceSource }
  | {
      kind: "returned";
      asset: string;
      items: TraceSource[];
      /** Base units, summed. */
      total: string;
      /** The amount of each, when they are all the same (shown as "12 × $0.19"). */
      each: string | null;
      /** Null when any of them has no dollar value. */
      usdValue: number | null;
    };

/**
 * Folds money returned by held-back buys into one line per asset (in the place of its first one), so twelve returns of $0.19 read as
 * one "Returned from 12 held-back buys" instead of twelve identical rows. Deposits and wallet balances stay one line each.
 */
export function groupSources(sources: TraceSource[]): SourceLine[] {
  const byAsset = new Map<string, TraceSource[]>();
  for (const s of sources) if (s.kind === "returned") byAsset.set(s.asset, [...(byAsset.get(s.asset) ?? []), s]);
  const lines: SourceLine[] = [];
  const placed = new Set<string>();
  for (const s of sources) {
    const group = s.kind === "returned" ? byAsset.get(s.asset)! : null;
    if (!group || group.length === 1) {
      lines.push({ kind: "one", source: s });
      continue;
    }
    if (placed.has(s.asset)) continue;
    placed.add(s.asset);
    const total = group.reduce((sum, g) => sum + BigInt(g.amount), 0n);
    const same = group.every((g) => g.amount === group[0]!.amount);
    const usd = group.every((g) => g.usdValue !== null) ? group.reduce((sum, g) => sum + g.usdValue!, 0) : null;
    lines.push({ kind: "returned", asset: s.asset, items: group, total: total.toString(), each: same ? group[0]!.amount : null, usdValue: usd });
  }
  return lines;
}
