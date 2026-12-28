import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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

/** Primary block two: where money may go. Choose a saved destination per chain, with a way to send there now. */
export function SendToCard({ chains, wallets, book }: { chains: ChainKey[]; wallets: Wallet[]; book: AddressBookEntry[] }) {
  const t = useT();
  const [picked, setPicked] = useState<Partial<Record<ChainKey, string>>>({});
  const [adding, setAdding] = useState<ChainKey | null>(null);
  const [sending, setSending] = useState<{ wallet: Wallet; to: string } | null>(null);

  return (
    <Surface className="flex flex-col gap-5 p-5 sm:p-6">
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
      <ul className="-my-3 flex flex-1 flex-col divide-y divide-border/70">
        {chains.map((chain) => {
          const entries = book.filter((e) => e.chain === chain);
          const destination = entries.find((e) => e.address === picked[chain]) ?? entries[0];
          const from = sourceWallet(wallets, chain);
          return (
            <li key={chain} className="grid min-h-[4.5rem] flex-1 grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 py-3 sm:flex sm:gap-4">
              <ChainIcon chain={chain} size={32} />
              <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-col sm:gap-0.5">
                <p className="flex items-center gap-2 text-base font-semibold">
                  {chainShortName(chain)}
                  {entries.length > 1 && (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      <span aria-hidden="true">+{entries.length - 1}</span>
                      <span className="sr-only">{t.plural("wallets.send.more", entries.length - 1)}</span>
                    </span>
                  )}
                </p>
                {destination && entries.length > 1 ? (
                  <Select value={destination.address} onValueChange={(address) => setPicked((prev) => ({ ...prev, [chain]: address }))}>
                    <SelectTrigger
                      aria-label={t("wallets.send.title") + " · " + chainShortName(chain)}
                      size="sm"
                      className="col-span-full row-start-2 mt-1 w-full sm:max-w-80"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {entries.map((entry) => (
                          <SelectItem key={entry.address} value={entry.address}>
                            <DestinationAvatar label={entry.label} icon={entry.icon} size="xs" />
                            <span className="truncate">{entry.label}</span>
                            <span className="font-mono text-xs text-muted-foreground">{shortMiddle(entry.address, 6, 4)}</span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : destination ? (
                  <p className="col-span-full row-start-2 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                    <DestinationAvatar label={destination.label} icon={destination.icon} size="xs" />
                    <span className="truncate">{destination.label}</span>
                    <span aria-hidden="true">&middot;</span>
                    <span className="shrink-0 font-mono text-xs" title={destination.address}>
                      {shortMiddle(destination.address, 6, 4)}
                    </span>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">{t("wallets.send.none")}</p>
                )}
              </div>
              {destination ? (
                <Button
                  variant="outline"
                  className="h-10 rounded-lg px-3 text-sm"
                  disabled={!from}
                  title={from ? undefined : t("wallets.send.noKeyWallet")}
                  onClick={() => from && setSending({ wallet: from, to: destination.address })}
                  aria-label={t("wallets.send.sendAria", {
                    from: from?.label ?? t("wallets.send.walletFallback"),
                    to: destination.label,
                    chain: chainShortName(chain),
                  })}
                >
                  {t("wallets.send.send")}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="h-10 rounded-lg px-3 text-sm"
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
