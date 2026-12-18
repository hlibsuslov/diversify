import type { ReactNode } from "react";
import { ChevronDownIcon, KeyRoundIcon, NetworkIcon, ShieldIcon, SlidersHorizontalIcon, WalletIcon, ZapIcon, type LucideIcon } from "lucide-react";
import type { Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Address } from "@/components/common/address";
import { AddressBlock } from "@/components/common/address-block";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GasLine } from "./gas-line";

/** How the key exists, and the one thing that means for the owner. A standalone key is never said to come back with the phrase. */
const KEY_SOURCE = {
  seed: { label: "wallets.card.sourceSeed", hint: "wallets.card.hintSeed" },
  standalone: { label: "wallets.card.sourceStandalone", hint: "wallets.card.hintStandalone" },
  watch: { label: "wallets.card.sourceWatch", hint: "wallets.card.hintWatch" },
  contract: { label: "wallets.card.sourceContract", hint: "wallets.card.hintContract" },
} as const satisfies Record<Wallet["keySource"], { label: MessageKey; hint: MessageKey }>;

function Row({ icon: Icon, label, children, className }: { icon: LucideIcon; label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative flex min-w-0 flex-col ps-6", className)}>
      <dt className="text-xs text-muted-foreground">
        <Icon aria-hidden="true" className="absolute start-0 top-0.5 size-4 text-muted-foreground" />
        {label}
      </dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

/**
 * Everything the owner rarely needs: how the key exists, the derivation path, the full address, the gas reserve and the
 * state of a contract wallet, then the private key action. The reveal dialog fetches the key after password confirmation.
 */
export function WalletDetails({
  wallet,
  open,
  onOpenChange,
  onReveal,
}: {
  wallet: Wallet;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReveal: (w: Wallet) => void;
}) {
  const t = useT();
  const source = KEY_SOURCE[wallet.keySource];
  const panelId = `wallet-details-${wallet.id}`;
  return (
    <div className="@container/wallet-details border-t pt-1">
      <button
        type="button"
        className="flex min-h-9 w-full items-center gap-2 rounded-lg text-start text-sm font-semibold outline-hidden hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
      >
        <SlidersHorizontalIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {t("wallets.card.technical")}
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("ml-auto size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")}
        />
      </button>
      <div id={panelId} hidden={!open}>
        {open && (
          <dl className="grid gap-x-4 gap-y-2.5 pt-1.5 @min-[24rem]/wallet-details:grid-cols-2">
            <Row icon={ShieldIcon} label={t("wallets.card.keyLabel")} className={cn(!wallet.derivationPath && "col-span-full")}>
              <span className="block font-medium">{t(source.label)}</span>
              <span className="block text-xs text-muted-foreground">{t(source.hint)}</span>
            </Row>
            {wallet.derivationPath && (
              <Row icon={NetworkIcon} label={t("wallets.card.pathLabel")}>
                <span className="font-mono wrap-anywhere">{wallet.derivationPath}</span>
              </Row>
            )}
            <Row icon={WalletIcon} label={t("wallets.card.addressLabel")} className="col-span-full">
              <AddressBlock address={wallet.address} chain={wallet.chain} className="items-center [&>p]:py-0 [&>p]:leading-snug" verify />
            </Row>
            {wallet.hasKey && (
              <Row icon={ZapIcon} label={t("wallets.card.gasLabel")} className="col-span-full">
                <GasLine wallet={wallet} />
              </Row>
            )}
            {wallet.vault && (
              <>
                <Row icon={ShieldIcon} label={t("wallets.card.contractLabel")} className="col-span-full">
                  <Badge variant={wallet.vault.deployed ? "success" : "info"}>
                    {wallet.vault.deployed ? t("wallets.card.vaultActive") : t("wallets.card.vaultConfirming")}
                  </Badge>
                </Row>
                <Row icon={WalletIcon} label={t("wallets.card.vaultOwner")}>
                  <Address value={wallet.vault.owner} chain={wallet.chain} head={10} tail={8} />
                </Row>
                <Row icon={WalletIcon} label={t("wallets.card.vaultOperator")}>
                  <Address value={wallet.vault.operator} chain={wallet.chain} head={10} tail={8} />
                </Row>
              </>
            )}
          </dl>
        )}
        {open && wallet.hasKey && (
          <Button type="button" variant="ghost" size="sm" className="mt-2 gap-2 px-0" onClick={() => onReveal(wallet)}>
            <KeyRoundIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            {t("wallets.card.reveal")}
          </Button>
        )}
      </div>
    </div>
  );
}
