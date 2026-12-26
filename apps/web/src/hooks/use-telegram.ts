import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TelegramBind, TelegramPatch, TelegramSetup, TelegramSetupResult, TelegramStatus } from "@diversify/shared";
import type { z } from "zod";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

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

/** `gcTime: 0`: the setup call carries the bot token in its variables; nothing keeps them once the form is gone. */
function useBindMutation<V>(fn: (v: V) => Promise<TelegramSetupResult>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent },
    gcTime: 0,
    mutationFn: fn,
    onSuccess: (res) => {
      if (res.bind) qc.setQueryData(qk.telegramBind, res.bind);
      return qc.invalidateQueries({ queryKey: qk.telegram });
    },
  });
}

function useTelegramMutation<V>(fn: (v: V) => Promise<unknown>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent },
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}

/** Saves the bot token and owner username. The token is write-only: the server never returns it. */
export const useSetupTelegram = () => useBindMutation((v: TelegramSetup) => api.put<TelegramSetupResult>("/integrations/telegram", v), true);
/**
 * A new one-time bind link, for the master password; the current binding stays until it is used. For another account its
 * username is saved too, after the password was accepted: a wrong one changes nothing.
 */
export const useTelegramLink = () =>
  useBindMutation(async ({ password, ownerUsername }: { password: string; ownerUsername?: string }) => {
    const res = await api.post<TelegramSetupResult>("/integrations/telegram/rebind", { password });
    if (ownerUsername === undefined) return res;
    return { ...res, ...(await api.patch<TelegramStatus>("/integrations/telegram", { ownerUsername })) };
  }, true);
/**
 * What the bot reports. Not optimistic (Settings apply model 1): a switch moves when the server has saved it, and a refusal
 * leaves it where it was. The answer is the new status, so both Settings pages update from it at once.
 */
export function usePatchTelegram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: PatchInput) => api.patch<TelegramStatus>("/integrations/telegram", v),
    onSuccess: (status) => qc.setQueryData(qk.telegram, status),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}
export const useRemoveTelegram = () => useTelegramMutation(() => api.delete<void>("/integrations/telegram"));

/** Sends one test message to the bound chat. "ok" means Telegram accepted it, not that the owner has read it. */
export function useTestTelegram() {
  return useMutation({ meta: { silent: true }, mutationFn: () => api.post<unknown>("/integrations/telegram/test", {}) });
}
