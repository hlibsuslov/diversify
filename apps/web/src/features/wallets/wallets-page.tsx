import { useState } from "react";
import { CHAINS, type ChainKey, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageTitle } from "@/components/layout/sub-nav";
import { SectionHead } from "@/components/common/section";
import { ErrorState } from "@/components/common/states";
import { useAddressBook } from "@/hooks/use-address-book";
import { useOverview } from "@/hooks/use-overview";
import { useWallets } from "@/hooks/use-wallets";
import { MAINNET_KEYS, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { ContractWalletCard } from "./contract-wallet-card";
import { CreateWalletDialog } from "./create-wallet-dialog";
import { ReceiveCard } from "./receive-card";
import { RevealKeyDialog } from "./reveal-key-dialog";
import { SecuritySummary } from "./security-summary";
import { SendToCard } from "./send-to-card";
import { WalletCard } from "./wallet-card";
import { WithdrawDialog } from "./withdraw-dialog";

/** Networks the panel works with: the enabled ones, or (while that is unknown) the ones that already have a wallet. */
function usableChains(enabled: ChainKey[] | null, wallets: Wallet[]): ChainKey[] {
  const real = (k: ChainKey) => CHAINS[k].kind !== "mock";
  const keys = enabled ?? (wallets.length > 0 ? ORDERED_CHAIN_KEYS.filter((k) => wallets.some((w) => w.chain === k)) : MAINNET_KEYS);
  return keys.filter(real);
}

export default function WalletsPage() {
  const t = useT();
  const wallets = useWallets();
  const overview = useOverview();
  const book = useAddressBook();
  const [withdrawFrom, setWithdrawFrom] = useState<Wallet | null>(null);
  const [revealing, setRevealing] = useState<Wallet | null>(null);

  const enabled = overview.data ? ORDERED_CHAIN_KEYS.filter((k) => overview.data.chains.some((c) => c.key === k && c.enabled)) : null;
  const chains = usableChains(enabled, wallets.data ?? []);

  return (
    <>
      <PageTitle>{t("nav.wallets")}</PageTitle>
      {wallets.isPending || (overview.isPending && !wallets.isError) ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2 lg:gap-8" role="status" aria-label={t("wallets.page.loading")}>
          <Skeleton className="h-[26rem] rounded-3xl" />
          <Skeleton className="h-[26rem] rounded-3xl" />
        </div>
      ) : wallets.isError ? (
        <ErrorState error={wallets.error} onRetry={() => void wallets.refetch()} className="rounded-3xl" />
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2 lg:gap-8">
            <ReceiveCard wallets={wallets.data} chains={chains} />
            {book.isError ? (
              <ErrorState error={book.error} onRetry={() => void book.refetch()} title={t("wallets.page.destinationsUnavailable")} className="rounded-3xl" />
            ) : book.data ? (
              <SendToCard chains={chains} wallets={wallets.data} book={book.data} />
            ) : (
              <Skeleton className="min-h-[26rem] rounded-3xl" role="status" aria-label={t("wallets.destinations.loading")} />
            )}
          </div>

          {wallets.data.length > 0 && (
            <section aria-labelledby="wallets-all" className="flex flex-col gap-4">
              <SectionHead
                id="wallets-all"
                title={
                  <>
                    {t("wallets.page.all")} <span className="font-normal text-muted-foreground">{wallets.data.length}</span>
                  </>
                }
                description={t("wallets.page.allDesc")}
                action={
                  <CreateWalletDialog
                    trigger={
                      <Button variant="outline" size="lg">
                        {t("wallets.create.add")}
                      </Button>
                    }
                  />
                }
              />
              <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 lg:gap-6">
                {wallets.data.map((w) => (
                  <WalletCard key={w.id} wallet={w} onWithdraw={setWithdrawFrom} onReveal={setRevealing} />
                ))}
              </div>
            </section>
          )}

          {overview.data && <ContractWalletCard chains={chains} status={overview.data.chains} wallets={wallets.data} />}

          <SecuritySummary />
        </>
      )}
      <WithdrawDialog wallet={withdrawFrom} onClose={() => setWithdrawFrom(null)} />
      <RevealKeyDialog wallet={revealing} onClose={() => setRevealing(null)} />
    </>
  );
}
