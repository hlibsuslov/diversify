import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { normalizeAsset, type Watchlist, type WatchToken } from "@diversify/shared";
import { loadWatchlist } from "@/lib/watchlist-move";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export const watchTokenKey = (token: WatchToken): string => `${token.chain}:${normalizeAsset(token.chain, token.address)}`;

const add = (tokens: WatchToken[]) => api.post<Watchlist>("/watchlist", { tokens });

/** The tokens the owner follows, kept on the server. */
export function useWatchlist() {
  const editing = useIsMutating({ mutationKey: qk.watchlist }) > 0;
  return useQuery({
    queryKey: qk.watchlist,
    queryFn: () => loadWatchlist(() => localStorage, { get: () => api.get<Watchlist>("/watchlist"), add }),
    // An answer from before an edit must not undo what the screen already shows.
    enabled: !editing,
  });
}

/** Adds or removes one token. Shown at once; the server's list replaces it when the last edit is answered. */
export function useEditWatchlist() {
  const qc = useQueryClient();
  const { mutate } = useMutation({
    mutationKey: qk.watchlist,
    scope: { id: "watchlist" },
    mutationFn: ({ token, follow }: { token: WatchToken; follow: boolean }) =>
      follow ? add([token]) : api.delete<Watchlist>(`/watchlist/${token.chain}/${encodeURIComponent(token.address)}`),
    onSuccess: (list) => {
      if (qc.isMutating({ mutationKey: qk.watchlist }) === 1) qc.setQueryData(qk.watchlist, list);
    },
    // Refused or lost: what the server has.
    onError: () => qc.invalidateQueries({ queryKey: qk.watchlist, refetchType: "all" }),
  });
  return (token: WatchToken, follow: boolean) => {
    void qc.cancelQueries({ queryKey: qk.watchlist });
    qc.setQueryData<Watchlist>(qk.watchlist, (now) => {
      const rest = (now?.tokens ?? []).filter((x) => watchTokenKey(x) !== watchTokenKey(token));
      return { tokens: follow ? [...rest, token] : rest };
    });
    mutate({ token, follow });
  };
}
