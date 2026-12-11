import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useSession() {
  return useQuery({ queryKey: qk.session, queryFn: () => api.get<Session>("/auth/session"), staleTime: 60_000, retry: false });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/auth/logout"),
    onSuccess: () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
      return qc.invalidateQueries({ queryKey: qk.session });
    },
  });
}
