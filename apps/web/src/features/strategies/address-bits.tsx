import { useRef, useState, type ReactNode } from "react";
import { FuelIcon, QrCodeIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, formatUnits, type Wallet } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { CopyButton, CopyTextButton } from "@/components/common/copy-button";
import { Modal } from "@/components/common/modal";
import { chainShortName } from "@/features/wallets/chain-names";
import { QrCode } from "@/features/wallets/qr-code";
import { useWalletGas } from "@/hooks/use-wallets";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * A deposit address in one line: the short address opens its QR code, the icon next to it copies it.
 * `name` titles the QR dialog (the strategy the address belongs to), `note` adds a line under the QR.
 */
export function WalletAddress({ wallet, name, note, className }: { wallet: Wallet; name: string; note?: ReactNode; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chain = CHAINS[wallet.chain];
  // The dialog has no Radix trigger, so give focus back to the button that opened it.
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      <span className={cn("inline-flex min-w-0 items-center gap-0.5", className)}>
        <button
          ref={trigger}
          type="button"
          onClick={() => setOpen(true)}
          title={wallet.address}
          aria-label={t("home.addresses.showQr", { name })}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="truncate">{shortMiddle(wallet.address, 6, 5)}</span>
          <QrCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
        <CopyButton value={wallet.address} label={t("home.deposit.copy", { chain: chain.name })} className="size-8 [&_svg:not([class*='size-'])]:size-4" />
      </span>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={name}
        description={t("strategies.deposit.onlyChain", { chain: chainShortName(wallet.chain) })}
        size="sm"
        bodyClassName="p-6"
      >
        <div className="flex flex-col items-center gap-5">
          <div className="w-56 max-w-full">
            <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
          </div>
          <p className="w-full text-center font-mono text-sm leading-relaxed break-all select-all">{wallet.address}</p>
          <CopyTextButton value={wallet.address} variant="outline" className="h-11 w-full rounded-xl text-base">
            {t("explorer.copyAddress")}
          </CopyTextButton>
          {note}
        </div>
      </Modal>
    </>
  );
}

/** Native balance of a deposit address and how many swaps it still pays for; a clear warning once it runs low. */
export function GasStatus({
  wallet,
  className,
  alignEnd = false,
  compact = false,
}: {
  wallet: Wallet;
  className?: string;
  alignEnd?: boolean;
  compact?: boolean;
}) {
  const t = useT();
  const q = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  if (q.isPending) return <Skeleton className="h-5 w-40" role="status" aria-label={t("wallets.gas.loading")} />;
  if (q.isError) return <span className={cn("text-sm text-muted-foreground", className)}>{t("home.addresses.gasUnavailable")}</span>;
  const g = q.data;
  const meta = CHAINS[wallet.chain];
  const critical = g.runway === 0 || BigInt(g.native) === 0n;
  const guidance = g.low || (compact && critical) ? t("home.addresses.lowGas", { symbol: meta.nativeSymbol }) : undefined;
  const compactTone = critical ? "text-danger" : g.low ? "text-warning" : "text-muted-foreground";

  return (
    <span className={cn("flex min-w-0 flex-col gap-0.5 text-sm", className)}>
      <span
        className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums", alignEnd && "md:justify-end", compact && compactTone)}
        title={compact ? guidance : undefined}
      >
        <FuelIcon className={cn("size-4 shrink-0", !compact && (g.low ? "text-warning" : "text-muted-foreground"))} aria-hidden="true" />
        <span className="sr-only">{t("home.gas.title")}:</span>
        <span className={cn("font-medium", !compact && (g.low ? "text-warning" : "text-foreground"))}>
          {formatUnits(g.native, meta.nativeDecimals, 4)} {meta.nativeSymbol}
        </span>
        {g.runway !== null && <span className={cn(!compact && "text-muted-foreground")}>{t.plural("home.gas.swaps", g.runway)}</span>}
        {compact && guidance && <span className="sr-only">{guidance}</span>}
      </span>
      {guidance && !compact && (
        <span className="flex items-start gap-1.5 text-warning">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {guidance}
        </span>
      )}
    </span>
  );
}
