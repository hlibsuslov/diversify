import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from "@/components/ui/command";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { shortMiddle } from "@/lib/format";
import { useState } from "react";
import { Link } from "react-router";
import { ExternalLinkIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsUpDownIcon } from "lucide-react";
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

function AddressPicker({ options, option, onPick }: { options: StrategyWallet[]; option: StrategyWallet; onPick: (id: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const index = options.indexOf(option);
  function step(delta: number) {
    const selected = options[(index + delta + options.length) % options.length];
    if (selected) onPick(selected.wallet.id);
  }
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-xl bg-muted/60 p-1">
      <Button variant="ghost" size="icon" aria-label={t("wallets.receive.previousAddress")} onClick={() => step(-1)}>
        <ChevronLeftIcon />
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("wallets.receive.whichAddress")}
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg bg-card px-3 text-sm shadow-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-live="polite"
              className="line-clamp-2 min-w-0 flex-1 text-left text-sm leading-tight font-medium wrap-anywhere @md:line-clamp-1"
              title={nameOf(option)}
            >
              {nameOf(option)}
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {index + 1} / {options.length}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent collisionPadding={12} className="w-[min(calc(100vw-2rem),max(21rem,var(--radix-popover-trigger-width)))] p-0">
          <Command label={t("wallets.receive.whichAddress")}>
            <CommandInput placeholder={t("wallets.receive.searchAddress")} />
            <CommandList className="max-h-[min(19rem,45dvh)] p-1">
              <CommandEmpty>{t("wallets.receive.noMatch")}</CommandEmpty>
              {options.map((o) => (
                <CommandItem
                  key={o.wallet.id}
                  value={o.wallet.id}
                  keywords={[nameOf(o), o.wallet.label, o.wallet.address]}
                  data-checked={o === option}
                  onSelect={() => {
                    onPick(o.wallet.id);
                    setOpen(false);
                  }}
                  className="cursor-pointer gap-3 rounded-lg px-3 py-2.5"
                >
                  <ChainIcon chain={o.wallet.chain} size={22} />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-medium wrap-anywhere">{nameOf(o)}</span>
                    <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                      <span className="truncate">{o.wallet.label}</span>
                      <span className="shrink-0 font-mono whitespace-nowrap">{shortMiddle(o.wallet.address, 7, 5)}</span>
                    </span>
                  </span>
                  {!o.wallet.enabled && <Badge variant="warning">{t("home.brief.paused")}</Badge>}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <Button variant="ghost" size="icon" aria-label={t("wallets.receive.nextAddress")} onClick={() => step(1)}>
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

/** QR and address as one centered stack; side by side once the card is wide enough (container query on the card). */
function AddressPanel({ option, named }: { option: StrategyWallet; named: boolean }) {
  const t = useT();
  const { wallet } = option;
  const chain = CHAINS[wallet.chain];
  return (
    <div className="flex flex-col items-center gap-6 text-center @md:flex-row @md:gap-8 @md:text-left">
      <div className="w-40 shrink-0 @md:w-36">
        <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
      </div>
      <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-4 @md:items-start">
        <div className="flex flex-col items-center gap-1.5 @md:items-start">
          <p className="flex flex-wrap items-center justify-center gap-2 text-sm font-medium @md:justify-start">
            <span className="min-w-0 wrap-anywhere">{named ? nameOf(option) : wallet.label}</span>
            {wallet.keySource === "contract" && <Badge variant="info">{t("wallets.contract.title")}</Badge>}
            {!wallet.enabled && <Badge variant="warning">{t("home.brief.paused")}</Badge>}
          </p>
          <p className="max-w-xs font-mono text-sm leading-relaxed text-balance break-all select-all @md:max-w-none">{wallet.address}</p>
        </div>
        <div className="flex items-center gap-2">
          <CopyTextButton value={wallet.address} className="h-10 rounded-lg px-4 text-sm">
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
    <Surface className="@container flex flex-col gap-5 p-5 sm:p-6">
      <SectionHead title={t("wallets.receive.title")} description={t("wallets.receive.desc")} />
      {!chain ? (
        <p className="text-sm text-muted-foreground">{t("wallets.receive.noNetwork")}</p>
      ) : (
        <div className="flex flex-1 flex-col gap-4">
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
          <div className="flex flex-1 flex-col justify-center gap-4 text-base">
            {option ? (
              <>
                {options.length > 1 && <AddressPicker key={chain} options={options} option={option} onPick={setWalletId} />}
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
      <SegmentedControl aria-label={t("wallets.chainLabel")} value={value} onValueChange={(v) => onChange(v as ChainKey)} width="full">
        {chains.map((key) => (
          <SegmentedControlItem key={key} value={key}>
            {/* On a narrow card the name alone fits; the icon comes back once there is room for both. */}
            <span className="hidden @sm:inline-flex">
              <ChainIcon chain={key} size={18} />
            </span>
            {chainShortName(key)}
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
