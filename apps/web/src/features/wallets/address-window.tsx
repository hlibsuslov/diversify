import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { type ChainKey, CHAINS, explorerUrl } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { play } from "@/components/common/mascot-stage";
import { Modal } from "@/components/common/modal";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { AddressMascot } from "./address-mascot";
import { chainShortName } from "./chain-names";
import { QrCode } from "./qr-code";
import { SupportedAssets } from "./supported-assets";

export interface AddressWindowProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  address: string;
  /** Every chain the address takes money on: one, or several of one family. */
  chains: readonly [ChainKey, ...ChainKey[]];
  /** The wallets behind it: a deposit to any of them is seen here. */
  wallets: readonly string[];
  /** What the strategies paid from it buy with; none: nothing is said. */
  assets?: readonly string[];
  /** What happens to money sent here, when it is not invested. */
  note?: string | undefined;
}

/**
 * Where to send money, wherever it is asked for: the network in the head, the code, the whole address and one button, then what may be sent. The
 * mascot stays in the head, away from the code, which a camera has to read.
 */
export function AddressWindow({ open, onOpenChange, title, address, chains, wallets, assets = [], note }: AddressWindowProps) {
  const t = useT();
  const [first] = chains;
  const several = chains.length > 1;
  const half = Math.ceil(address.length / 2);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      figure={<AddressMascot wallets={wallets} className="size-14 sm:size-18" />}
      headerClassName="border-b-0 pt-5 pb-3 pl-19 sm:pl-23"
      title={<span className="wrap-anywhere">{title}</span>}
      description={
        <span className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
          <span className="inline-flex shrink-0 -space-x-1.5" aria-hidden="true">
            {chains.map((c) => (
              <ChainIcon key={c} chain={c} size={20} className={several ? "rounded-full ring-2 ring-popover" : undefined} />
            ))}
          </span>
          {several
            ? t("strategies.deposit.sendOnly", { chain: chains.map(chainShortName).join(" · ") })
            : t("strategies.deposit.onlyNetwork", { chain: chainShortName(first) })}
        </span>
      }
      bodyClassName="px-5 pt-1 pb-5"
    >
      <div className="flex flex-col gap-4">
        <div className="mx-auto w-56 max-w-full sm:w-64">
          <QrCode
            value={address}
            label={t("strategies.deposit.qr", { chain: chains.map((c) => CHAINS[c].name).join(" · ") })}
            className="ring-1 ring-foreground/10"
          />
        </div>
        <p data-private className="text-center font-mono text-[15px] leading-relaxed wrap-anywhere select-all">
          {address.slice(0, half)}
          <wbr />
          {address.slice(half)}
        </p>
        <div className="flex gap-2">
          <CopyTextButton value={address} className="h-11 min-w-0 flex-1 rounded-xl text-base" onCopied={() => play("nod")}>
            {t("explorer.copyAddress")}
          </CopyTextButton>
          {!several && first !== "mock" && (
            <Button asChild variant="ghost" size="icon-lg" className="size-11">
              <a href={explorerUrl(first, "address", address)} target="_blank" rel="noreferrer noopener" aria-label={t("explorer.openAddress")}>
                <ExternalLinkIcon />
              </a>
            </Button>
          )}
        </div>
        {assets.length > 0 && <SupportedAssets chains={chains} assets={assets} />}
        <div className="flex flex-col gap-1.5">
          {note && (
            <p role="note" className="flex items-start gap-2 text-sm">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              {note}
            </p>
          )}
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
            {t("strategies.deposit.lostWarning")}
          </p>
        </div>
      </div>
    </Modal>
  );
}
