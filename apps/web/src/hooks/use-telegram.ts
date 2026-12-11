import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TelegramBind, TelegramPatch, TelegramSetup, TelegramSetupResult, TelegramStatus } from "@diversify/shared";
import type { z } from "zod";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

type SetupInput = z.infer<typeof TelegramSetup>;
type PatchInput = z.infer<typeof TelegramPatch>;

/** While the bot waits for /start (or a re-bind link is pending), poll so the card updates by itself. */
export function useTelegram() {
  return useQuery({
    queryKey: qk.telegram,
    queryFn: () => api.get<TelegramStatus>("/integrations/telegram"),
    refetchInterval: (q) => (q.state.data?.status === "waiting_for_start" || q.state.data?.bindExpiresAt ? 3000 : false),
  });
}

/**
 * The one-time bind link from the last setup or re-bind. Kept only in this tab's memory: the server
 * stores a hash and never returns the code again, so after a reload the owner asks for a new link.
 */
export function useTelegramBind() {
  return useQuery({ queryKey: qk.telegramBind, queryFn: () => null as TelegramBind | null, initialData: null, staleTime: Infinity, gcTime: Infinity });
}

function useBindMutation<V>(fn: (v: V) => Promise<TelegramSetupResult>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent },
    mutationFn: fn,
    onSuccess: (res) => {
      if (res.bind) qc.setQueryData(qk.telegramBind, res.bind);
      return qc.invalidateQueries({ queryKey: qk.telegram });
    },
  });
}

function useTelegramMutation<V>(fn: (v: V) => Promise<TelegramStatus | void>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent },
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}

/** Saves the bot token and owner username. The token is write-only: the server never returns it. */
export const useSetupTelegram = () => useBindMutation((v: SetupInput) => api.put<TelegramSetupResult>("/integrations/telegram", v), true);
/** A new one-time bind link; the current binding stays until it is used. */
export const useRebindTelegram = () => useBindMutation(() => api.post<TelegramSetupResult>("/integrations/telegram/rebind", {}));
/** Optimistic: switches flip at once and roll back if the server refuses. */
export function usePatchTelegram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: PatchInput) => api.patch<TelegramStatus>("/integrations/telegram", v),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: qk.telegram });
      const previous = qc.getQueryData<TelegramStatus>(qk.telegram);
      qc.setQueryData<TelegramStatus>(qk.telegram, (old) =>
        old
          ? {
              ...old,
              ...(v.ownerUsername && { ownerUsername: v.ownerUsername.replace(/^@/, "") }),
              notifications: { ...old.notifications, ...v.notifications },
            }
          : old,
      );
      return { previous };
    },
    onError: (_e, _v, ctx) => ctx?.previous && qc.setQueryData(qk.telegram, ctx.previous),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}
export const useRemoveTelegram = () => useTelegramMutation(() => api.delete<void>("/integrations/telegram"));

/** Sends a test message to the bound chat. */
export function useTestTelegram() {
  return useMutation({ meta: { silent: true }, mutationFn: () => api.post<unknown>("/integrations/telegram/test", {}) });
}
