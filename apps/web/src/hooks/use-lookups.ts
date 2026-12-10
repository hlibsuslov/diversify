import { useMemo } from "react";
import { tNow } from "@/lib/i18n";
import type { Lookups } from "@/features/activity/activity-row";
import { useAddressBook } from "./use-address-book";
import { useStrategies } from "./use-strategies";
import { useWallets } from "./use-wallets";

/** Names for ids and addresses, so timeline rows read as sentences. Missing data just falls back to generic words. */
export function useLookups(): Lookups {
  const wallets = useWallets();
  const strategies = useStrategies();
  const book = useAddressBook();
  return useMemo<Lookups>(
    () => ({
      wallet: (id) => wallets.data?.find((w) => w.id === id)?.label,
      strategy: (id) => (id ? (strategies.data?.find((s) => s.id === id)?.name ?? tNow("live.deletedStrategy")) : undefined),
      destination: (address) => (address ? book.data?.find((e) => e.address.toLowerCase() === address.toLowerCase())?.label : undefined),
    }),
    [wallets.data, strategies.data, book.data],
  );
}
