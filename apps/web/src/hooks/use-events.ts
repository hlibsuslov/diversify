import { useInfiniteQuery } from "@tanstack/react-query";
import type { EventCategory, EventEntry } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { EventLevel } from "@/lib/types";

const PAGE_SIZE = 100;

export function useEvents(level: EventLevel | undefined, category?: EventCategory) {
  return useInfiniteQuery({
    queryKey: qk.events({ level: level ?? null, category: category ?? null }),
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) => api.get<EventEntry[]>("/events", { level, category, limit: PAGE_SIZE, beforeId: pageParam }, signal),
    getNextPageParam: (last) => (last.length < PAGE_SIZE ? undefined : last.at(-1)?.id),
  });
}
