import { useEffect, useRef } from "react";

/** Below the sticky header, px. */
const TOP = 72;

interface Options {
  /** Rows before this page, across all results. */
  offset: number;
  limit: number;
  /** The rows listed are still the previous page's. */
  loading: boolean;
  onResize: (limit: number, keepRow: number) => void;
}

/**
 * Where a paged list stands after its page changes: a turned page starts at the top of the list, and another page size
 * keeps the row that was first on screen. Nothing moves while the top of the list is in view already.
 */
export function useListScroll({ offset, limit, loading, onResize }: Options) {
  const listRef = useRef<HTMLDivElement>(null);
  const rowToShow = useRef<number | null>(null);
  const view = `${offset}:${limit}`;
  const shown = useRef(view);

  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const list = listRef.current;
    if (list && rowToShow.current === null && list.getBoundingClientRect().top < TOP) list.scrollIntoView({ block: "start" });
  }, [view]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `view` is the trigger: a page already in cache never loads
  useEffect(() => {
    const row = rowToShow.current;
    if (row === null || loading) return;
    rowToShow.current = null;
    const found = listRef.current?.querySelectorAll("tbody tr")[row - offset];
    if (found) window.scrollBy({ top: found.getBoundingClientRect().top - TOP, behavior: "instant" });
  }, [loading, offset, view]);

  function resize(next: number) {
    const list = listRef.current;
    const scrolled = Boolean(list && list.getBoundingClientRect().top < TOP);
    const first = scrolled ? Array.from(list?.querySelectorAll("tbody tr") ?? []).findIndex((r) => r.getBoundingClientRect().bottom > TOP) : -1;
    const keep = offset + Math.max(0, first);
    rowToShow.current = scrolled ? keep : null;
    onResize(next, keep);
  }

  return { listRef, resize };
}
