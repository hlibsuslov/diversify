import type { KeyBoundsInput } from "@diversify/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from "@/lib/types";

export function useApiKeys() {
  return useQuery({ queryKey: qk.apiKeys, queryFn: () => api.get<ApiKey[]>("/api-keys") });
}

/** `silent`: the caller shows a refusal itself. The answer carries the secret, shown once: `gcTime: 0` so the mutation cache drops it as soon as the dialog lets go. */
export function useCreateApiKey({ silent = false } = {}) {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { silent, answers: "shy" },
    mutationFn: (v: { name: string; scope: ApiKeyScope; bounds?: KeyBoundsInput; password?: string }) => api.post<ApiKeyCreated>("/api-keys", v),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}

export function useSetKeyBounds({ silent = false } = {}) {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { silent, answers: "nod" },
    mutationFn: ({ id, ...body }: { id: string; bounds: KeyBoundsInput; password?: string }) => api.patch<ApiKey>(`/api-keys/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}

export function useDeleteApiKey() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "shrug" },
    mutationFn: (id: string) => api.delete<void>(`/api-keys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}
