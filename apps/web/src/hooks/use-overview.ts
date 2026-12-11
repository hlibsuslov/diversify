import { useQuery } from "@tanstack/react-query";
import type { Overview } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useOverview() {
  return useQuery({ queryKey: qk.overview, queryFn: () => api.get<Overview>("/overview"), refetchInterval: 30_000 });
}
