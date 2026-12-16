import { ChevronDownIcon, KeyRoundIcon } from "lucide-react";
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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

/**
 * Everything the owner rarely needs: how the key exists, the derivation path, the full address, the gas reserve and the
 * state of a contract wallet, then the private key apart at the end. A whole-width row opens it; folded, the row says how the
 * key is kept. Opening it loads nothing secret: the key is fetched only after the password in the reveal dialog.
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
    <div className="flex flex-col gap-3 border-t pt-2">
      <button
        type="button"
        className="-mx-2 flex min-h-9 items-center gap-2 rounded-lg px-2 text-left text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
      >
        <span className="shrink-0 font-medium">{t("wallets.card.technical")}</span>
        {!open && <span className="ml-auto min-w-0 truncate text-xs">{t(source.label)}</span>}
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "ml-auto rotate-180")}
        />
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-3">
          <dl className="flex flex-col gap-3">
            <Row label={t("wallets.card.keyLabel")}>
              <span className="block">{t(source.label)}</span>
              <span className="block text-xs text-muted-foreground">{t(source.hint)}</span>
            </Row>
            {wallet.derivationPath && (
              <Row label={t("wallets.card.pathLabel")}>
                <span className="font-mono text-xs break-all">{wallet.derivationPath}</span>
              </Row>
            )}
            <Row label={t("wallets.card.addressLabel")}>
              <AddressBlock address={wallet.address} chain={wallet.chain} verify actions={false} />
            </Row>
            {wallet.hasKey && (
              <Row label={t("wallets.card.gasLabel")}>
                <GasLine wallet={wallet} />
              </Row>
            )}
            {wallet.vault && (
              <>
                <Row label={t("wallets.card.contractLabel")}>
                  <Badge variant={wallet.vault.deployed ? "success" : "info"}>
                    {wallet.vault.deployed ? t("wallets.card.vaultActive") : t("wallets.card.vaultConfirming")}
                  </Badge>
                </Row>
                <Row label={t("wallets.card.vaultOwner")}>
                  <Address value={wallet.vault.owner} chain={wallet.chain} head={10} tail={8} />
                </Row>
                <Row label={t("wallets.card.vaultOperator")}>
                  <Address value={wallet.vault.operator} chain={wallet.chain} head={10} tail={8} />
                </Row>
              </>
            )}
          </dl>
          {wallet.hasKey && (
            // The one sensitive action, apart from the facts: it opens the password dialog and nothing more.
            <div className="border-t pt-3">
              <Button type="button" variant="outline" size="sm" onClick={() => onReveal(wallet)}>
                <KeyRoundIcon data-icon="inline-start" />
                {t("wallets.card.reveal")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
