import { useState } from "react";
import { Link } from "react-router";
import { ExternalLinkIcon } from "lucide-react";
import { CHAINS, explorerUrl, type ChainKey, type Strategy, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { SectionHead, Surface } from "@/components/common/section";
import { SourcesGear } from "@/components/common/sources-gear";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import { QrCode } from "./qr-code";
import { groupWallets, type StrategyWallet } from "./wallet-groups";

/**
 * The deposit addresses of one chain: the strategies' own, enabled first. A wallet no strategy uses is not offered,
 * since money sent there is not invested. Vault-role wallets hold bought tokens and don't take deposits.
 */
function depositWallets(wallets: Wallet[], strategies: Strategy[], chain: ChainKey): StrategyWallet[] {
  return (
    groupWallets(
      wallets.filter((w) => w.chain === chain && w.role === "deposit"),
      strategies,
    )
      // A lane wallet credits only stablecoins, as its strategy's share on that chain: deposits go to where strategies take them.
      .strategies.filter((option) => option.strategies.length > 0)
      .sort((a, b) => Number(b.wallet.enabled) - Number(a.wallet.enabled))
  );
}

const nameOf = ({ strategies }: StrategyWallet) => strategies.map((s) => s.name).join(" · ");

/** QR and address as one centered stack; side by side once the card is wide enough (container query on the card). */
function AddressPanel({ option, named }: { option: StrategyWallet; named: boolean }) {
  const t = useT();
  const { wallet } = option;
  const chain = CHAINS[wallet.chain];
  return (
    <div className="flex flex-col items-center gap-6 text-center @md:flex-row @md:gap-8 @md:text-left">
      <div className="w-44 shrink-0 @md:w-40">
        <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
      </div>
      <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-4 @md:items-start">
        <div className="flex flex-col items-center gap-1.5 @md:items-start">
          <p className="flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground @md:justify-start">
            {named && <span className="min-w-0 [overflow-wrap:anywhere]">{nameOf(option)}</span>}
            {wallet.keySource === "contract" && <Badge variant="info">{t("wallets.contract.title")}</Badge>}
            {!wallet.enabled && <Badge variant="warning">{t("home.brief.paused")}</Badge>}
          </p>
          <p className="max-w-xs font-mono text-sm leading-relaxed text-balance break-all select-all @md:max-w-none">{wallet.address}</p>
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
export function ReceiveCard({ wallets, strategies, chains }: { wallets: Wallet[]; strategies: Strategy[]; chains: ChainKey[] }) {
  const t = useT();
  const [picked, setPicked] = useState<ChainKey | null>(null);
  const [walletId, setWalletId] = useState<string | null>(null);
  const chain = picked && chains.includes(picked) ? picked : chains[0];
  const options = chain ? depositWallets(wallets, strategies, chain) : [];
  const option = options.find((o) => o.wallet.id === walletId) ?? options[0];

  return (
    <Surface className="@container flex flex-col gap-6 p-5 sm:p-6 lg:p-8">
      <SectionHead title={t("wallets.receive.title")} description={t("wallets.receive.desc")} />
      {!chain ? (
        <p className="text-sm text-muted-foreground">{t("wallets.receive.noNetwork")}</p>
      ) : (
        <div className="flex flex-1 flex-col gap-6">
          {chains.length > 1 && (
            <ChainPicker
              chains={chains}
              value={chain}
              onChange={(next) => {
                setPicked(next);
                setWalletId(null);
              }}
            />
          )}
          <div className="flex flex-1 flex-col justify-center gap-6 text-base">
            {option ? (
              <>
                {options.length > 1 && (
                  <Select value={option.wallet.id} onValueChange={setWalletId}>
                    <SelectTrigger aria-label={t("wallets.receive.whichAddress")} size="lg" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {options.map((o) => (
                          <SelectItem key={o.wallet.id} value={o.wallet.id}>
                            {nameOf(o)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
                {/* With a picker above, the strategy name is already on screen. */}
                <AddressPanel key={option.wallet.id} option={option} named={options.length === 1} />
              </>
            ) : (
              <div className="flex flex-col items-center gap-4 py-6 text-center">
                <ChainIcon chain={chain} size={40} />
                <div className="flex flex-col gap-1">
                  <p className="text-lg font-semibold">{t("wallets.receive.noStrategy", { chain: chainShortName(chain) })}</p>
                  <p className="text-sm text-muted-foreground">{t("wallets.receive.strategyToReceive")}</p>
                </div>
                <Button asChild size="lg" className="h-11 rounded-xl px-5 text-base">
                  <Link to="/strategies?new=1">{t("home.brief.newStrategy")}</Link>
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Surface>
  );
}

/** Up to four networks: one segmented row across the card, equal segments. More (test networks): a select, so nothing clips. */
function ChainPicker({ chains, value, onChange }: { chains: ChainKey[]; value: ChainKey; onChange: (chain: ChainKey) => void }) {
  const t = useT();
  if (chains.length <= 4) {
    return (
      <SegmentedControl
        role="radiogroup"
        size="xl"
        aria-label={t("wallets.chainLabel")}
        value={value}
        onValueChange={(v) => onChange(v as ChainKey)}
        className="w-full rounded-full p-1"
      >
        {chains.map((key) => (
          <SegmentedControlItem key={key} value={key} className="flex-auto gap-2 rounded-full px-2 @sm:flex-1 @sm:px-4">
            {/* On a narrow card the name alone fits; the icon comes back once there is room for both. */}
            <span className="hidden @sm:inline-flex">
              <ChainIcon chain={key} size={18} />
            </span>
            <span className="truncate">{chainShortName(key)}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    );
  }
  return (
    <Select value={value} onValueChange={(v) => onChange(v as ChainKey)}>
      <SelectTrigger aria-label={t("wallets.chainLabel")} size="lg" className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {chains.map((key) => (
            <SelectItem key={key} value={key}>
              <ChainIcon chain={key} size={18} />
              {chainShortName(key)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
