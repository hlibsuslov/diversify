import { ExternalLinkIcon } from "lucide-react";
import { CHAINS, explorerUrl, type Strategy, type Wallet } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyTextButton } from "@/components/common/copy-button";
import { Modal } from "@/components/common/modal";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import { QrCode } from "./qr-code";

/** Where to send money to one wallet: its QR, the full address to copy, and a warning when no strategy would invest it. */
export function ReceiveDialog({ wallet, strategies, onClose }: { wallet: Wallet | null; strategies: Strategy[]; onClose: () => void }) {
  const t = useT();
  return (
    <Modal
      open={wallet !== null}
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={wallet ? t("wallets.receive.dialogTitle", { label: wallet.label }) : ""}
    >
      {wallet && <ReceiveBody wallet={wallet} invested={strategies.some((s) => s.walletId === wallet.id)} />}
    </Modal>
  );
}

function ReceiveBody({ wallet, invested }: { wallet: Wallet; invested: boolean }) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <div className="w-44">
        <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
      </div>
      <p className="max-w-xs font-mono text-sm leading-relaxed break-all select-all">{wallet.address}</p>
      <div className="flex items-center gap-2">
        <CopyTextButton value={wallet.address} className="h-10 rounded-xl px-5 text-base">
          {t("explorer.copyAddress")}
        </CopyTextButton>
        {wallet.chain !== "mock" && (
          <Button asChild variant="ghost" size="icon-lg" className="size-10">
            <a href={explorerUrl(wallet.chain, "address", wallet.address)} target="_blank" rel="noreferrer noopener" aria-label={t("explorer.openAddress")}>
              <ExternalLinkIcon />
            </a>
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("strategies.deposit.onlyChain", { chain: chainShortName(wallet.chain) })}</p>
      {!invested && (
        <Alert variant="warning" role="note" className="text-left">
          <AlertDescription>{t("wallets.receive.notInvested")}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
