import { type Answers, turned } from "@/components/common/mascot-answers";
import { markOwn } from "@/features/live/own-actions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  defaultSources,
  type CrossChainSettingsPatch,
  type HistorySettings,
  type KeySendChange,
  type ReclaimRentSettings,
  type RpcTestRequest,
  type RpcTestResult,
  type Settings,
  type SourcesPatch,
} from "@diversify/shared";
import { api } from "@/lib/api";
import { askAgain } from "@/lib/query-client";
import { qk } from "@/lib/query-keys";

export type SettingsPatchInput = Partial<
  Omit<Settings, "tradingMode" | "liveAllowedByEnv" | "killSwitch" | "sources" | "crossChain" | "keySends" | "keyBuys" | "reclaimRent" | "history">
>;

export function useSettings() {
  return useQuery({ queryKey: qk.settings, queryFn: () => api.get<Settings>("/settings"), refetchInterval: askAgain });
}

const DEFAULT_SOURCES = defaultSources();

/** The owner's data sources; the built-in ones until settings load. */
export function useSources() {
  return useSettings().data?.sources ?? DEFAULT_SOURCES;
}

function useSettingsMutation<V>(
  fn: (v: V) => Promise<unknown>,
  { answers, silent = false, ...opts }: { gcTime?: number; silent?: boolean; answers?: Answers<V> } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    ...opts,
    meta: { silent, ...(answers && { answers: answers as Answers }) },
    mutationFn: fn,
    // Also after a failure: a timed-out request may still have been applied, so the panel shows what the server now has.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: qk.settings }), qc.invalidateQueries({ queryKey: qk.overview })]),
  });
}

/** The venue that a patch switches, on or off: it carries all of them. */
function venueTurned(before: Settings["venues"] | undefined, after: SettingsPatchInput["venues"]): boolean | undefined {
  if (!before || !after) return undefined;
  return Object.entries(after).find(([venue, v]) => v.enabled !== before[venue as keyof typeof before]?.enabled)?.[1].enabled;
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useSettingsMutation((patch: SettingsPatchInput) => api.patch("/settings", patch), {
    answers: ({ venues }) => turned(venueTurned(qc.getQueryData<Settings>(qk.settings)?.venues, venues)),
  });
}

/** Trading with real money gets no applause, and neither does a stop or its end: the banner and the mark tell those. */
export const useSetTradingMode = () =>
  useSettingsMutation((v: { mode: "paper" | "live"; confirmPhrase?: string }) => api.post("/settings/trading-mode", v), {
    answers: ({ mode }) => (mode === "live" ? null : "nod"),
  });

export const useSetKillSwitch = () =>
  useSettingsMutation((v: { on: boolean; reason?: string }) => {
    markOwn("kill");
    return api.post("/settings/kill-switch", v);
  });

/** Owner-only: explorers, contract checkers, AI assistant and RPC endpoints. */
export const useUpdateSources = () => useSettingsMutation((patch: SourcesPatch) => api.patch("/settings/sources", patch), { answers: "nod" });

/**
 * Pings one RPC endpoint without saving it: its network, latest block and latency. The URL may hold a key, so the
 * mutation cache drops it at once (gcTime 0); the caller shows a failure itself (silent).
 */
export const useTestRpc = () =>
  useMutation({ gcTime: 0, meta: { silent: true }, mutationFn: (v: RpcTestRequest) => api.post<RpcTestResult>("/settings/sources/rpc-test", v) });

/** Owner-only: whether bridges may run at all, and the bounds a route must stay within. */
export const useSetCrossChain = () =>
  useSettingsMutation((patch: CrossChainSettingsPatch) => api.patch("/settings/cross-chain", patch), {
    answers: ({ enabled, autoLanes }) => turned(enabled ?? autoLanes),
  });

/** Owner-only: whether the engine closes empty Solana token accounts by itself (ADR 0026). */
export const useSetReclaimRent = () =>
  useSettingsMutation((v: ReclaimRentSettings) => api.patch("/settings/reclaim-rent", v), { answers: ({ enabled }) => turned(enabled) });

/** Owner-only: whether removing a wallet, strategy or basket keeps its history or erases it (ADR 0029). */
export const useSetHistory = () =>
  useSettingsMutation((v: HistorySettings) => api.patch("/settings/history", v), { answers: ({ onRemove }) => turned(onRemove === "keep") });

/** Whether removing something erases its history now: the confirmations say which. */
export const useErasesHistory = (): boolean => useSettings().data?.history?.onRemove === "erase";

/** Owner-only: the most API keys may send, or spend on buying, in 24 hours. Raising it carries the master password: not kept, and the dialog shows a refusal. */
export const useSetKeyLimit = (limit: "key-sends" | "key-buys", { silent = false } = {}) =>
  useSettingsMutation((v: KeySendChange) => api.patch(limit === "key-sends" ? "/settings/key-sends" : "/settings/key-buys", v), {
    gcTime: 0,
    silent,
    answers: "nod",
  });
