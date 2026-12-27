import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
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

/** Forgets everything but the session, so nothing read under a former one is shown, not even while it is read again. */
export function forgetAllButSession(qc: QueryClient): void {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== qk.session[0] });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/auth/logout"),
    onSuccess: () => {
      signingOut = true;
      forgetAllButSession(qc);
      return qc.invalidateQueries({ queryKey: qk.session });
    },
  });
}

export const SESSIONS_KEY = ["auth-sessions"] as const;

/** The browsers signed in to this server. Wallet sign-in only. */
export function useSessions() {
  return useQuery({ queryKey: SESSIONS_KEY, queryFn: () => api.get<AuthSession[]>("/auth/sessions") });
}

/** Signs one other browser out, or all of them. One that signed in after this one takes the master password. */
export function useEndSessions({ silent = false } = {}) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent, answers: "shrug" },
    mutationFn: ({ id, password }: { id: string | "others"; password?: string }) =>
      api.delete<AuthSession[]>(id === "others" ? "/auth/sessions" : `/auth/sessions/${id}`, password ? { password } : undefined),
    onSuccess: (list) => qc.setQueryData(SESSIONS_KEY, list),
    // The variables may hold the password.
    gcTime: 0,
    // It may have ended by itself meanwhile: show what is left.
    onError: () => qc.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });
}
