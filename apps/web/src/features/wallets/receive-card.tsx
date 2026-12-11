import { useState } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { CHAINS, explorerUrl, type ChainKey, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { SectionHead, Surface } from "@/components/common/section";
import { SourcesGear } from "@/components/common/sources-gear";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import { CreateWalletDialog } from "./create-wallet-dialog";
import { QrCode } from "./qr-code";

/** The deposit addresses of one chain, enabled first. Vault-role wallets hold bought tokens and don't take deposits. */
function depositWallets(wallets: Wallet[], chain: ChainKey): Wallet[] {
  return wallets.filter((w) => w.chain === chain && w.role === "deposit").sort((a, b) => Number(b.enabled) - Number(a.enabled));
}

/** QR and address as one centered stack; side by side once the card is wide enough (container query on the card). */
function AddressPanel({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  return (
    <div className="flex flex-col items-center gap-6 text-center @md:flex-row @md:gap-8 @md:text-left">
      <div className="w-44 shrink-0 @md:w-40">
        <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
      </div>
      <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-4 @md:items-start">
        <div className="flex flex-col items-center gap-1.5 @md:items-start">
          <p className="flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground @md:justify-start">
            <span className="min-w-0 [overflow-wrap:anywhere]">{wallet.label}</span>
            {wallet.keySource === "contract" && <Badge variant="info">{t("wallets.contract.title")}</Badge>}
            {!wallet.enabled && <Badge variant="warning">{t("home.brief.paused")}</Badge>}
          </p>
          <p className="max-w-xs font-mono text-sm leading-relaxed break-all select-all @md:max-w-none">{wallet.address}</p>
        </div>
        <div className="flex items-center gap-2">
          <CopyTextButton value={wallet.address} className="h-11 rounded-xl px-5 text-base">
            {t("explorer.copyAddress")}
          </CopyTextButton>
          {wallet.chain !== "mock" && (
            <>
              <Button asChild variant="ghost" size="icon-lg" className="size-11">
                <a href={explorerUrl(wallet.chain, "address", wallet.address)} target="_blank" rel="noreferrer noopener" aria-label={t("explorer.openAddress")}>
                  <ExternalLinkIcon />
                </a>
              </Button>
              <SourcesGear section="explorers" />
            </>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t("strategies.deposit.onlyChain", { chain: chainShortName(wallet.chain) })}</p>
      </div>
    </div>
  );
}

/** Primary block one: where to send money. One address with a QR per chain. */
export function ReceiveCard({ wallets, chains }: { wallets: Wallet[]; chains: ChainKey[] }) {
  const t = useT();
  const [picked, setPicked] = useState<ChainKey | null>(null);
  const [walletId, setWalletId] = useState<string | null>(null);
  const chain = picked && chains.includes(picked) ? picked : chains[0];
  const options = chain ? depositWallets(wallets, chain) : [];
  const wallet = options.find((w) => w.id === walletId) ?? options[0];

  return (
    <Surface className="@container flex flex-col gap-6 p-5 sm:p-6 lg:p-8">
      <SectionHead title={t("wallets.receive.title")} description={t("wallets.receive.desc")} />
      {!chain ? (
        <p className="text-sm text-muted-foreground">{t("wallets.receive.noNetwork")}</p>
      ) : (
        <Tabs
          value={chain}
          onValueChange={(v) => {
            setPicked(v as ChainKey);
            setWalletId(null);
          }}
          className="flex-1 gap-6"
        >
          {chains.length > 1 && (
            <TabsList
              aria-label={t("wallets.chainLabel")}
              className="group-data-horizontal/tabs:h-auto w-full max-w-full justify-start gap-1 overflow-x-auto rounded-full p-1"
            >
              {chains.map((key) => (
                <TabsTrigger key={key} value={key} className="h-10 flex-1 shrink-0 rounded-full px-2 text-[13px] data-active:shadow-sm sm:px-4 sm:text-[15px]">
                  <ChainIcon chain={key} size={18} />
                  {chainShortName(key)}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          <TabsContent value={chain} className="flex flex-1 flex-col justify-center gap-6 text-base">
            {wallet ? (
              <>
                {options.length > 1 && (
                  <Select value={wallet.id} onValueChange={setWalletId}>
                    <SelectTrigger aria-label={t("wallets.receive.whichAddress")} className="h-10 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {options.map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            {w.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
                <AddressPanel key={wallet.id} wallet={wallet} />
              </>
            ) : (
              <div className="flex flex-col items-center gap-4 py-6 text-center">
                <ChainIcon chain={chain} size={40} />
                <div className="flex flex-col gap-1">
                  <p className="text-lg font-semibold">{t("wallets.receive.noAddress", { chain: chainShortName(chain) })}</p>
                  <p className="text-sm text-muted-foreground">{t("wallets.receive.createToReceive")}</p>
                </div>
                <CreateWalletDialog
                  key={chain}
                  defaultChain={chain}
                  trigger={
                    <Button size="lg" className="h-11 rounded-xl px-5 text-base">
                      {t("home.deposit.create")}
                    </Button>
                  }
                />
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </Surface>
  );
}
