import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useApiKeys } from "@/hooks/use-api-keys";
import { useOverview } from "@/hooks/use-overview";
import { useProviders } from "@/hooks/use-providers";
import { useSettings } from "@/hooks/use-settings";
import { useTelegram } from "@/hooks/use-telegram";
import { useVault } from "@/hooks/use-vault";
import { attentionItems, type Fetched, hintItems, pageTones, type StatusInput, uncheckedPages } from "./settings-status";

/** An answer in hand counts even while it is refreshed; a failure with nothing in hand is "couldn't check". */
function useFetched<T>({ data, isError }: UseQueryResult<T>): Fetched<T> {
  return useMemo(() => (data !== undefined ? { state: "ok", data } : isError ? { state: "error" } : { state: "loading" }), [data, isError]);
}

/**
 * The state of Settings from the requests its pages already make (settings, Telegram, API keys, connections, vault, the overview the top bar refreshes): the
 * sidebar marks and the Overview read the same answers the pages do, nothing is asked twice and nothing new is asked.
 */
export function useSettingsStatus() {
  const queries = [useSettings(), useTelegram(), useApiKeys(), useProviders(), useVault(), useOverview()] as const;
  const settings = useFetched(queries[0]);
  const telegram = useFetched(queries[1]);
  const keys = useFetched(queries[2]);
  const providers = useFetched(queries[3]);
  const vault = useFetched(queries[4]);
  const overview = useFetched(queries[5]);
  const status = useMemo(() => {
    const input: StatusInput = { settings, telegram, keys, providers, vault, overview };
    return { input, attention: attentionItems(input), hints: hintItems(input), unchecked: uncheckedPages(input), tones: pageTones(input) };
  }, [settings, telegram, keys, providers, vault, overview]);
  /** Asks again only for what failed. */
  const retry = () => {
    for (const q of queries) if (q.isError) void q.refetch();
  };
  return { ...status, retry };
}
