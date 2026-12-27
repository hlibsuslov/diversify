import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProviderSettingsUpdate, ProviderSettingsView, ProviderTestRequest, ProviderTestResult } from "@diversify/shared";
import type { z } from "zod";
import { turned } from "@/components/common/mascot-answers";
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
// Silent: the dialogs show a failure next to the field, so no second, generic toast.
const SECRET_SAFE = { gcTime: 0, meta: { silent: true } } as const;

/** Whether it gives a value, or takes one away. */
const sets = ({ keys = {}, rpc = {} }: ProviderUpdate) => Object.values(keys).some(Boolean) || Object.values(rpc).some((urls) => urls.length > 0);

/**
 * Owner-only. The answer is the new view, so the banner about a restart comes with it. An RPC list is stored in the
 * data sources (settings.sources.rpc) and changes the chain's endpoint in use, so those are read again too.
 */
export function useSaveProviders() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { silent: true, answers: (update: ProviderUpdate) => turned(sets(update)) },
    mutationFn: (update: ProviderUpdate) => api.put<ProviderView>("/providers", update),
    onSuccess: (view, update) => {
      qc.setQueryData(qk.providers, view);
      if (update.rpc) return Promise.all([qc.invalidateQueries({ queryKey: qk.settings }), qc.invalidateQueries({ queryKey: qk.overview })]);
    },
  });
}

/** One request to the provider with the typed or the saved value; nothing is saved. */
export function useTestProvider() {
  return useMutation({ ...SECRET_SAFE, mutationFn: (v: ProviderTest) => api.post<ProviderTestOutcome>("/providers/test", v) });
}
