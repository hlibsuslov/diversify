import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from "@/lib/types";

export function useApiKeys() {
  return useQuery({ queryKey: qk.apiKeys, queryFn: () => api.get<ApiKey[]>("/api-keys") });
}

export function useCreateApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; scope: ApiKeyScope }) => api.post<ApiKeyCreated>("/api-keys", v),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}

export function useDeleteApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api-keys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}
