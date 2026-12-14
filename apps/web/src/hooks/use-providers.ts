import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProviderSettingsUpdate, ProviderSettingsView, ProviderTestRequest, ProviderTestResult } from "@diversify/shared";
import type { z } from "zod";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export type ProviderView = z.infer<typeof ProviderSettingsView>;
export type ProviderItem = ProviderView["items"][number];
export type ProviderUpdate = z.input<typeof ProviderSettingsUpdate>;
export type ProviderTest = z.input<typeof ProviderTestRequest>;
export type ProviderTestOutcome = z.infer<typeof ProviderTestResult>;

/** What each RPC endpoint and service key is for, where its value comes from, masked. The server never returns the value itself. */
export function useProviders() {
  return useQuery({ queryKey: qk.providers, queryFn: () => api.get<ProviderView>("/providers") });
}

// gcTime 0: the typed value (a key, an RPC URL with a key in it) is the mutation's variables; don't keep them in the cache.
const SECRET_SAFE = { gcTime: 0 } as const;

/** Owner-only. The answer is the new view, so the banner about a restart comes with it. */
export function useSaveProviders() {
  const qc = useQueryClient();
  return useMutation({
    ...SECRET_SAFE,
    mutationFn: (update: ProviderUpdate) => api.put<ProviderView>("/providers", update),
    onSuccess: (view) => qc.setQueryData(qk.providers, view),
  });
}

/** One request to the provider with the typed or the saved value; nothing is saved. */
export function useTestProvider() {
  return useMutation({ ...SECRET_SAFE, mutationFn: (v: ProviderTest) => api.post<ProviderTestOutcome>("/providers/test", v) });
}
