import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";

interface Stale {
  queryKey: QueryKey;
  /** Only this query, not the ones whose key begins with it. */
  exact?: boolean;
}

/** What a buy's step can change. A strategy's own list entry holds its pot; what is under it (readiness, previews) is asked for on its page. */
export const AFTER_EXECUTION: readonly Stale[] = [
  { queryKey: qk.executionsAll },
  { queryKey: qk.overview },
  { queryKey: qk.analyticsAll },
  { queryKey: qk.convertGroupAll },
  { queryKey: qk.wallets },
  { queryKey: qk.strategies, exact: true },
];
export const AFTER_DEPOSIT: readonly Stale[] = [
  { queryKey: qk.depositsAll },
  // Home's sum of deposits. Not all the analytics: a deposit changes nothing that was bought.
  { queryKey: qk.analyticsDaily },
  { queryKey: qk.activityFeedAll },
  { queryKey: qk.overview },
  { queryKey: qk.wallets },
  { queryKey: qk.strategies, exact: true },
];
export const AFTER_MOVE: readonly Stale[] = [
  { queryKey: qk.bridges },
  { queryKey: qk.activityFeedAll },
  { queryKey: qk.overview },
  { queryKey: qk.strategies, exact: true },
];
/** Everything the stream keeps fresh: what it said while it was down is not said again. */
export const AFTER_GAP: readonly Stale[] = [
  ...AFTER_EXECUTION,
  ...AFTER_DEPOSIT,
  ...AFTER_MOVE,
  { queryKey: qk.eventsAll },
  { queryKey: qk.books },
  { queryKey: qk.settings },
  // A server that was started again may have come back with its vault locked.
  { queryKey: qk.vault, exact: true },
];

/** One round of refreshing covers this long: a buy says about 13 things in a few seconds, and a batch has several buys. */
export const REFRESH_EVERY_MS = 1_000;

const covers = (wide: Stale, narrow: Stale) =>
  wide !== narrow && !wide.exact && wide.queryKey.length <= narrow.queryKey.length && wide.queryKey.every((part, i) => part === narrow.queryKey[i]);

/**
 * Marks queries as out of date, at most one round per REFRESH_EVERY_MS: the first news at once, what follows it together. Asking again
 * on each event sent hundreds of requests per batch, the wallets' balances (chain reads) among them.
 */
export function createRefresher(qc: Pick<QueryClient, "invalidateQueries">) {
  let due = new Map<string, Stale>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const round = () => {
    timer = null;
    if (due.size === 0) return;
    const all = [...due.values()];
    due = new Map();
    timer = setTimeout(round, REFRESH_EVERY_MS);
    // A query under two of the keys would be asked for twice.
    for (const stale of all) if (!all.some((other) => covers(other, stale))) void qc.invalidateQueries(stale);
  };
  return {
    refresh(stale: readonly Stale[]): void {
      for (const s of stale) due.set(JSON.stringify([s.queryKey, s.exact ?? false]), s);
      if (timer === null) round();
    },
    stop(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      due.clear();
    },
  };
}
