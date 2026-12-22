import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ActivityFeedItem, ActivityFeedPage, ActivityFeedType, ChainKey } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export type FeedItem = ActivityFeedItem;
/** What the timeline shows: everything grouped by batch, or one kind of event. */
export type FeedType = ActivityFeedType;

export interface FeedFilters {
  type: FeedType;
  chain?: ChainKey | undefined;
  strategyId?: string | undefined;
}

/** A stable React key for a timeline entry. */
export function feedKey(item: FeedItem): string {
  if (item.kind === "move") return `m:${item.move.op.id}`;
  return item.kind === "batch" ? `b:${item.batch.id}` : item.kind === "deposit" ? `d:${item.deposit.id}` : `x:${item.execution.id}`;
}

/**
 * The timeline: one entry per batch (what funded it, what it bought, where it went), and a row for each
 * deposit, manual trade or withdrawal that is not part of one. The server groups and pages it; showing
 * more means asking for a larger `count`.
 */
export function useActivityFeed(filters: FeedFilters, count: number) {
  const q = useQuery({
    queryKey: qk.activityFeed({ ...filters, limit: count }),
    queryFn: ({ signal }) =>
      api.get<ActivityFeedPage>(
        "/activity/feed",
        { type: filters.type, chain: filters.chain, strategyId: filters.strategyId, limit: count, offset: 0 },
        signal,
      ),
    placeholderData: keepPreviousData,
  });
  return {
    items: q.data?.items ?? [],
    isPending: q.isPending,
    isFetching: q.isFetching,
    error: q.error,
    refetch: () => void q.refetch(),
    hasMore: (q.data?.total ?? 0) > count,
    /** Entries matching the filters on the server, undefined until the first answer. */
    total: q.data?.total,
  };
}
