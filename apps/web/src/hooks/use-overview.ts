import { useQuery } from "@tanstack/react-query";
import type { Overview } from "@diversify/shared";
import { api } from "@/lib/api";
import { askAgain } from "@/lib/query-client";
import { qk } from "@/lib/query-keys";

/** `poll: false`: only what the event stream says is out of date, or what failed, is asked for again. */
export function useOverview({ poll = true }: { poll?: boolean } = {}) {
  return useQuery({ queryKey: qk.overview, queryFn: () => api.get<Overview>("/overview"), refetchInterval: poll ? 30_000 : askAgain });
}
