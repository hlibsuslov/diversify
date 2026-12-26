/** A run of pages the pager doesn't list; keyed by the side it stands on. */
export type PageGap = "start" | "end";

/**
 * The page numbers (1-based) a pager lists: the first, the last, and the current one with `siblings` on each side. The list
 * keeps one length wherever you are, so the buttons don't move under the pointer. A gap always hides at least two pages.
 */
export function pageItems(current: number, count: number, siblings = 1): (number | PageGap)[] {
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const slots = siblings * 2 + 5;
  if (count <= slots) return range(1, count);
  const edge = slots - 2;
  if (current <= edge - siblings) return [...range(1, edge), "end", count];
  if (current > count - edge + siblings) return [1, "start", ...range(count - edge + 1, count)];
  return [1, "start", ...range(current - siblings, current + siblings), "end", count];
}
