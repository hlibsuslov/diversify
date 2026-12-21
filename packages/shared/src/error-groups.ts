/** One failure as the panel holds it: its public code, where and when it happened, and the original text. */
export interface ErrorOccurrence<C extends string = string> {
  code: string | null | undefined;
  chain?: C | null;
  at?: string | null;
  detail?: string | null;
}

/** The same failure seen once or many times (docs/design/error-display.md, "Grouping"). */
export interface ErrorGroup<C extends string = string> {
  code: string;
  count: number;
  /** The chains it happened on, in the order first seen. */
  chains: C[];
  firstAt: string | null;
  lastAt: string | null;
  /** Up to three distinct original texts, newest first. */
  details: string[];
}

const MAX_DETAILS = 3;

const time = (at: string | null | undefined) => (at ? Date.parse(at) : Number.NaN);

/**
 * Failures with the same code, one group each: a count, the chains, the first and last time, a few original texts. Sorted by
 * count, then by the latest. Occurrences without a code are left out.
 */
export function groupErrors<C extends string>(items: readonly ErrorOccurrence<C>[]): ErrorGroup<C>[] {
  const groups = new Map<string, ErrorGroup<C> & { stamped: { at: number; detail: string }[] }>();
  for (const item of items) {
    if (!item.code) continue;
    let g = groups.get(item.code);
    if (!g) {
      g = { code: item.code, count: 0, chains: [], firstAt: null, lastAt: null, details: [], stamped: [] };
      groups.set(item.code, g);
    }
    g.count++;
    if (item.chain && !g.chains.includes(item.chain)) g.chains.push(item.chain);
    const at = time(item.at);
    if (Number.isFinite(at)) {
      if (g.firstAt === null || at < time(g.firstAt)) g.firstAt = item.at ?? null;
      if (g.lastAt === null || at > time(g.lastAt)) g.lastAt = item.at ?? null;
    }
    const detail = item.detail?.trim();
    if (detail) g.stamped.push({ at: Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY, detail });
  }
  return [...groups.values()]
    .map(({ stamped, ...g }) => {
      const details: string[] = [];
      for (const s of stamped.sort((a, b) => b.at - a.at)) {
        if (details.length === MAX_DETAILS) break;
        if (!details.includes(s.detail)) details.push(s.detail);
      }
      return { ...g, details };
    })
    .sort((a, b) => b.count - a.count || (time(b.lastAt) || 0) - (time(a.lastAt) || 0));
}
