import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthSession, Session } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** `ended`: this page was signed in and the session ran out or was ended elsewhere, as opposed to the owner signing out here. */
type SessionState = Session & { ended: boolean };

let signingOut = false;

export function useSession() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.session,
    queryFn: async (): Promise<SessionState> => {
      const before = qc.getQueryData<SessionState>(qk.session);
      const now = await api.get<Session>("/auth/session");
      const ended = !now.authenticated && !signingOut && Boolean(before?.authenticated || before?.ended);
      if (!now.authenticated) signingOut = false;
      return { ...now, ended };
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/auth/logout"),
    onSuccess: () => {
      signingOut = true;
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
      return qc.invalidateQueries({ queryKey: qk.session });
    },
  });
}

const SESSIONS_KEY = ["auth-sessions"] as const;

/** The browsers signed in to this server. Wallet sign-in only. */
export function useSessions() {
  return useQuery({ queryKey: SESSIONS_KEY, queryFn: () => api.get<AuthSession[]>("/auth/sessions") });
}

/** Signs one other browser out, or all of them. */
export function useEndSessions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | "others") => api.delete<AuthSession[]>(id === "others" ? "/auth/sessions" : `/auth/sessions/${id}`),
    onSuccess: (list) => qc.setQueryData(SESSIONS_KEY, list),
    // It may have ended by itself meanwhile: show what is left.
    onError: () => qc.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });
}
