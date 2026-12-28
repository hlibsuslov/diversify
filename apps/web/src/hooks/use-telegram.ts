import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TelegramBind, TelegramPatch, TelegramSetup, TelegramSetupResult, TelegramAvatarSet, TelegramProfile, TelegramStatus } from "@diversify/shared";
import type { z } from "zod";
import { type Answers, turned } from "@/components/common/mascot-answers";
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
function useBindMutation<V>(fn: (v: V) => Promise<TelegramSetupResult>, answers: Answers) {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true, answers },
    gcTime: 0,
    mutationFn: fn,
    onSuccess: (res) => {
      if (res.bind) qc.setQueryData(qk.telegramBind, res.bind);
      return qc.invalidateQueries({ queryKey: qk.telegram });
    },
  });
}

/** Saves the bot token and owner username. The token is write-only: the server never returns it. */
export const useSetupTelegram = () => useBindMutation((v: TelegramSetup) => api.put<TelegramSetupResult>("/integrations/telegram", v), "connect");
/**
 * A new one-time bind link, for the master password; the current binding stays until it is used. For another account its
 * username is saved too, after the password was accepted: a wrong one changes nothing.
 */
export const useTelegramLink = () =>
  useBindMutation(async ({ password, ownerUsername }: { password: string; ownerUsername?: string }) => {
    const res = await api.post<TelegramSetupResult>("/integrations/telegram/rebind", { password });
    if (ownerUsername === undefined) return res;
    return { ...res, ...(await api.patch<TelegramStatus>("/integrations/telegram", { ownerUsername })) };
  }, "nod");
/**
 * What the bot reports. Not optimistic (Settings apply model 1): a switch moves when the server has saved it, and a refusal
 * leaves it where it was. The answer is the new status, so both Settings pages update from it at once.
 */
export function usePatchTelegram() {
  const qc = useQueryClient();
  return useMutation({
    // A switch sends itself alone; the hour of the summary is a value.
    meta: { answers: (v: PatchInput) => turned(Object.values(v.notifications ?? {}).find((on) => typeof on === "boolean")) },
    mutationFn: (v: PatchInput) => api.patch<TelegramStatus>("/integrations/telegram", v),
    onSuccess: (status) => qc.setQueryData(qk.telegram, status),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}
/** Gives the bot one of the mascot pictures. */
export function useSetTelegramAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: z.infer<typeof TelegramAvatarSet>) => api.put<TelegramStatus>("/integrations/telegram/avatar", v),
    onSuccess: (status) => qc.setQueryData(qk.telegram, status),
  });
}
export function useRemoveTelegramAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete<TelegramStatus>("/integrations/telegram/avatar"),
    onSuccess: (status) => qc.setQueryData(qk.telegram, status),
  });
}
/** The bot's name and texts, asked of Telegram. Keyed by the bot, so another one is read afresh. */
export function useTelegramProfile(bot: string | null) {
  return useQuery({
    queryKey: [...qk.telegram, "profile", bot],
    queryFn: () => api.get<TelegramProfile>("/integrations/telegram/profile"),
    staleTime: 60_000,
    retry: false,
  });
}
export function useSetTelegramProfile(bot: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: TelegramProfile) => api.put<TelegramProfile>("/integrations/telegram/profile", v),
    onSuccess: (profile) => qc.setQueryData([...qk.telegram, "profile", bot], profile),
    // A refusal can come half way: what Telegram holds now is read again.
    onError: () => qc.invalidateQueries({ queryKey: [...qk.telegram, "profile", bot] }),
  });
}
export function useRemoveTelegram() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "shrug" },
    mutationFn: () => api.delete<void>("/integrations/telegram"),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.telegram }),
  });
}

/** Sends one test message to the bound chat. "ok" means Telegram accepted it, not that the owner has read it. */
export function useTestTelegram() {
  return useMutation({ meta: { silent: true, answers: "glad" }, mutationFn: () => api.post<unknown>("/integrations/telegram/test", {}) });
}
