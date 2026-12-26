import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { HistoryNames } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { tNow } from "@/lib/i18n";
import { resolveParty, type Lookups } from "@/features/activity/activity-model";
import { useAddressBook } from "./use-address-book";

/** The names of everything the history mentions, what is archived or removed too. */
export function useHistoryNames() {
  return useQuery({ queryKey: qk.historyNames, queryFn: () => api.get<HistoryNames>("/activity/names") });
}

/** Names for ids and addresses, so feed rows say who and where. Missing data falls back to the bare address, never a guess. */
export function useLookups(): Lookups {
  const names = useHistoryNames();
  const book = useAddressBook();
  return useMemo<Lookups>(
    () => ({
      wallet: (id) => (id ? names.data?.wallets.find((w) => w.id === id) : undefined),
      strategy: (id) => (id ? (names.data?.strategies.find((s) => s.id === id)?.name ?? tNow("live.deletedStrategy")) : undefined),
      party: (chain, address) => resolveParty(chain, address, { wallets: names.data?.wallets ?? [], addressBook: book.data ?? [] }),
    }),
    [names.data, book.data],
  );
}
