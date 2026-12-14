import { ChevronDownIcon, KeyRoundIcon } from "lucide-react";
import type { Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Address } from "@/components/common/address";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GasLine } from "./gas-line";

const KEY_SOURCE = {
  seed: { label: "wallets.card.sourceSeed", variant: "info" },
  standalone: { label: "wallets.card.sourceStandalone", variant: "warning" },
  watch: { label: "wallets.card.sourceWatch", variant: "neutral" },
  contract: { label: "wallets.card.sourceContract", variant: "info" },
} as const satisfies Record<string, { label: MessageKey; variant: string }>;

/** What the key source means for the owner, in one sentence. */
function keyHint(wallet: Wallet, t: ReturnType<typeof useT>): string {
  switch (wallet.keySource) {
    case "seed":
      return t("wallets.card.hintSeed", { path: wallet.derivationPath ?? t("wallets.card.unknownPath") });
    case "standalone":
      return t("wallets.card.hintStandalone");
    case "contract":
      return t("wallets.card.hintContract");
    case "watch":
      return t("wallets.card.hintWatch");
  }
}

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
 * state of a contract wallet. Folded away until asked for, so the card shows what the money does, not how it is kept.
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
    <div className="flex flex-col gap-3 border-t pt-3">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2 h-8 self-start px-2 text-muted-foreground"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
      >
        {t("wallets.card.technical")}
        <ChevronDownIcon data-icon="inline-end" className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </Button>
      {open && (
        <dl id={panelId} className="flex flex-col gap-3">
          <Row label={t("wallets.card.keyLabel")}>
            <span className="flex flex-col items-start gap-1">
              <Badge variant={source.variant}>{t(source.label)}</Badge>
              <span className="text-xs text-muted-foreground">{keyHint(wallet, t)}</span>
            </span>
          </Row>
          {wallet.derivationPath && (
            <Row label={t("wallets.card.pathLabel")}>
              <span className="font-mono text-xs break-all">{wallet.derivationPath}</span>
            </Row>
          )}
          <Row label={t("wallets.card.addressLabel")}>
            <span className="flex items-start gap-1">
              <span className="min-w-0 font-mono text-xs break-all">{wallet.address}</span>
            </span>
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
          {wallet.hasKey && (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => onReveal(wallet)}>
                <KeyRoundIcon data-icon="inline-start" />
                {t("wallets.card.reveal")}
              </Button>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
