import { useRef, useState } from "react";
import { FuelIcon, QrCodeIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, formatUnits, type Wallet } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { CopyButton } from "@/components/common/copy-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AddressWindow, type AddressWindowProps } from "@/features/wallets/address-window";
import { useWalletGas } from "@/hooks/use-wallets";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * A deposit address in one line: the short address opens its QR code, the icon next to it copies it.
 * `name` says whose it is (its strategy) and titles the window with the code, unless `title` does; the rest of it: address-window.tsx. `chains`, `wallets`: when the
 * address is that of more than one wallet, on several chains. `quiet`: a line of text with bare icons for a list of
 * addresses, the whole address in a tooltip; on touch the targets grow to 44 px upwards, away from the line under it.
 */
export function WalletAddress({
  wallet,
  name,
  title = name,
  chains = [wallet.chain],
  wallets = [wallet.id],
  assets,
  note,
  className,
  quiet = false,
}: { wallet: Wallet; name: string; title?: string; className?: string; quiet?: boolean } & Partial<
  Pick<AddressWindowProps, "chains" | "wallets" | "assets" | "note">
>) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chain = CHAINS[wallet.chain];
  // The dialog has no Radix trigger, so give focus back to the button that opened it.
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) requestAnimationFrame(() => trigger.current?.focus());
  };
  const show = (
    <button
      ref={trigger}
      type="button"
      onClick={() => setOpen(true)}
      // Only the keyboard opens the tooltip on focus: the focus the closing window hands back must not pop it up after a click.
      onFocus={(event) => {
        if (quiet && !event.currentTarget.matches(":focus-visible")) event.preventDefault();
      }}
      title={quiet ? undefined : wallet.address}
      aria-label={t("home.addresses.showQr", { name })}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 rounded-md font-mono text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
        quiet
          ? "relative h-[22px] text-[13px] hover:text-primary pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:bottom-0 pointer-coarse:after:-top-[22px]"
          : "px-1.5 py-1 text-sm hover:bg-muted focus-visible:bg-muted",
      )}
    >
      <span className="truncate">{shortMiddle(wallet.address, 6, 5)}</span>
      <QrCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
  return (
    <>
      <span className={cn("inline-flex min-w-0 items-center", quiet ? "gap-1.5" : "gap-0.5", className)}>
        {quiet ? (
          <Tooltip>
            <TooltipTrigger asChild>{show}</TooltipTrigger>
            <TooltipContent data-private className="max-w-[min(20rem,90vw)] font-mono wrap-anywhere">
              {wallet.address}
            </TooltipContent>
          </Tooltip>
        ) : (
          show
        )}
        <CopyButton
          value={wallet.address}
          label={t("home.deposit.copy", { chain: chain.name })}
          className={cn(
            "size-8 [&_svg:not([class*='size-'])]:size-4",
            // The negative margins leave the icon on the column's edge and the line at its own height.
            quiet &&
              "relative -my-[5px] -mr-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1.5 pointer-coarse:after:-top-4 pointer-coarse:after:bottom-1.5",
          )}
        />
      </span>
      <AddressWindow
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        address={wallet.address}
        chains={chains}
        wallets={wallets}
        {...(assets && { assets })}
        note={note}
      />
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
