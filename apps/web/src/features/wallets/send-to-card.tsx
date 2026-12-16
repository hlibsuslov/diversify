import { useState } from "react";
import { Link } from "react-router";
import type { AddressBookEntry, ChainKey, Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { SectionHead, Surface } from "@/components/common/section";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { AddDestinationDialog } from "./add-destination-dialog";
import { chainShortName } from "./chain-names";
import { WithdrawDialog } from "./withdraw-dialog";

/** The wallet a withdrawal would come from: first enabled one that holds a key. */
const sourceWallet = (wallets: Wallet[], chain: ChainKey) => wallets.find((w) => w.chain === chain && w.hasKey && w.enabled);

/** Primary block two: where money may go. One saved destination per chain, with a way to send there now. */
export function SendToCard({ chains, wallets, book }: { chains: ChainKey[]; wallets: Wallet[]; book: AddressBookEntry[] }) {
  const t = useT();
  const [adding, setAdding] = useState<ChainKey | null>(null);
  const [sending, setSending] = useState<{ wallet: Wallet; to: string } | null>(null);

  return (
    <Surface className="flex flex-col gap-6 p-5 sm:p-6 lg:p-8">
      <SectionHead
        title={t("wallets.send.title")}
        description={t("wallets.send.desc")}
        action={
          <Button asChild variant="ghost" size="lg">
            <Link to="/wallets/destinations">{t("wallets.send.manage")}</Link>
          </Button>
        }
      />
      {/* Negative margin cancels the first and last row's padding, so rows sit as far from the title as the tabs in Receive do. */}
      <ul className="-my-3 flex flex-col divide-y divide-border/70">
        {chains.map((chain) => {
          const entries = book.filter((e) => e.chain === chain);
          const first = entries[0];
          const from = sourceWallet(wallets, chain);
          return (
            <li key={chain} className="flex min-h-[4.5rem] items-center gap-3 py-3 sm:gap-4">
              <ChainIcon chain={chain} size={32} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="flex items-center gap-2 text-base font-semibold">
                  {chainShortName(chain)}
                  {entries.length > 1 && (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      <span aria-hidden="true">+{entries.length - 1}</span>
                      <span className="sr-only">{t.plural("wallets.send.more", entries.length - 1)}</span>
                    </span>
                  )}
                </p>
                {first ? (
                  <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                    <DestinationAvatar label={first.label} icon={first.icon} size="xs" />
                    <span className="truncate">{first.label}</span>
                    <span aria-hidden="true">&middot;</span>
                    <span className="shrink-0 font-mono text-xs" title={first.address}>
                      {shortMiddle(first.address, 6, 4)}
                    </span>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">{t("wallets.send.none")}</p>
                )}
              </div>
              {first ? (
                <Button
                  variant="outline"
                  className="h-10 rounded-xl px-4 text-sm"
                  disabled={!from}
                  title={from ? undefined : t("wallets.send.noKeyWallet")}
                  onClick={() => from && setSending({ wallet: from, to: first.address })}
                  aria-label={t("wallets.send.sendAria", {
                    from: from?.label ?? t("wallets.send.walletFallback"),
                    to: first.label,
                    chain: chainShortName(chain),
                  })}
                >
                  {t("wallets.send.send")}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="h-10 rounded-xl px-4 text-sm"
                  onClick={() => setAdding(chain)}
                  aria-label={t("wallets.send.addAria", { chain: chainShortName(chain) })}
                >
                  {t("common.add")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <AddDestinationDialog open={adding !== null} onOpenChange={(o) => !o && setAdding(null)} chain={adding ?? undefined} />
      <WithdrawDialog wallet={sending?.wallet ?? null} initialTo={sending?.to} pickSource onClose={() => setSending(null)} />
    </Surface>
  );
}
