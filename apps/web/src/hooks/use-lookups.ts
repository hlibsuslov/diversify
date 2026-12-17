import { useMemo } from "react";
import { tNow } from "@/lib/i18n";
import { resolveParty, type Lookups } from "@/features/activity/activity-model";
import { useAddressBook } from "./use-address-book";
import { useStrategies } from "./use-strategies";
import { useWallets } from "./use-wallets";

/** Names for ids and addresses, so feed rows say who and where. Missing data falls back to the bare address, never a guess. */
export function useLookups(): Lookups {
  const wallets = useWallets();
  const strategies = useStrategies();
  const book = useAddressBook();
  return useMemo<Lookups>(
    () => ({
      wallet: (id) => (id ? wallets.data?.find((w) => w.id === id) : undefined),
      strategy: (id) => (id ? (strategies.data?.find((s) => s.id === id)?.name ?? tNow("live.deletedStrategy")) : undefined),
      party: (chain, address) => resolveParty(chain, address, { wallets: wallets.data ?? [], addressBook: book.data ?? [] }),
    }),
    [wallets.data, strategies.data, book.data],
  );
}
