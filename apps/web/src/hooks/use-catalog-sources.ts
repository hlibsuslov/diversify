import { useQuery } from "@tanstack/react-query";
import type { CatalogSource, ProviderStatus } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** The lists the asset catalog is built from, with when each was last read whole. */
export function useCatalogSources(only?: readonly CatalogSource[]) {
  const query = useQuery({
    queryKey: [...qk.providers, "catalog"],
    queryFn: async () => (await api.get<ProviderStatus[]>("/diagnostics/providers")).filter((p) => p.kind === "catalog" && p.configured),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  });
  return (query.data ?? []).filter((s) => !only || only.includes(s.id as CatalogSource));
}
