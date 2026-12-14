import { useState } from "react";
import { ArrowRightLeftIcon, EllipsisVerticalIcon, KeyRoundIcon, LinkIcon, RefreshCwIcon, SendIcon, StarIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { formatUnits, type Balance, type Strategy, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Address } from "@/components/common/address";
import { TokenIcon } from "@/components/common/token-icon";
import { ChainBadge } from "@/components/common/chain-badge";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useDeleteWallet, usePrimaryWallets, useSetPrimaryWallet, useUpdateWallet, useWalletBalances } from "@/hooks/use-wallets";
import { formatUsd, timeAgo } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { GasLine } from "./gas-line";
import { cn } from "@/lib/utils";

/** A balance that couldn't be read: one plain sentence, when it is tried again, Retry, and the server's detail folded away. */
function BalanceError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  const detail = error instanceof Error ? error.message : null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed p-3 text-sm" role="alert">
      <p className="font-medium">{t("wallets.card.balanceFailed")}</p>
      <p className="text-muted-foreground">{t("wallets.card.balanceRetrySoon")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCwIcon data-icon="inline-start" />
          {t("common.tryAgain")}
        </Button>
        {detail && (
          <details className="min-w-0 flex-1 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">{t("wallets.card.details")}</summary>
            <p className="mt-1 break-words [overflow-wrap:anywhere]">{detail}</p>
          </details>
        )}
      </div>
    </div>
  );
}

function BalanceList({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const q = useWalletBalances(wallet.id);
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label={t("wallets.card.loadingBalances")}>
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
      </div>
    );
  }
  // No balance yet: a short line, a retry and the detail on demand; never zero, never the SDK's raw text.
  if (q.isError && !q.data) return <BalanceError error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return null;
  const rows: Balance[] = [...q.data].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("wallets.card.noBalances")}</p>;
  const total = rows.reduce((sum, b) => sum + (b.usdValue ?? 0), 0);
  return (
    <div className="flex flex-col">
      {q.isError && (
        // The last balance read, marked as such: it is not presented as current.
        <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-warning" role="status">
          {t("wallets.card.staleBalance", { when: timeAgo(new Date(q.dataUpdatedAt).toISOString()) })}
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void q.refetch()}>
            {t("common.tryAgain")}
          </Button>
        </p>
      )}
      <ul className="flex flex-col divide-y">
        {rows.map((b) => (
          <li key={b.asset} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
            <span className="flex items-center gap-2 font-medium">
              <TokenIcon chain={wallet.chain} asset={b.asset} symbol={b.symbol} size="sm" />
              {b.symbol}
            </span>
            <span className="flex items-baseline gap-3 tabular-nums">
              <span>{formatUnits(b.amount, b.decimals, 6)}</span>
              <span className="w-20 text-right text-xs text-muted-foreground">{formatUsd(b.usdValue)}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex items-baseline justify-between border-t pt-2 text-sm">
        <span className="text-muted-foreground">{t("wallets.card.totalValue")}</span>
        <span className="font-semibold tabular-nums">{formatUsd(total)}</span>
      </div>
    </div>
  );
}

const KEY_SOURCE = {
  seed: { label: "wallets.card.sourceSeed", variant: "info" },
  standalone: { label: "wallets.card.sourceStandalone", variant: "warning" },
  watch: { label: "wallets.card.sourceWatch", variant: "neutral" },
  contract: { label: "wallets.card.sourceContract", variant: "info" },
} as const satisfies Record<string, { label: MessageKey; variant: string }>;

function KeySourceBadge({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const meta = KEY_SOURCE[wallet.keySource];
  const badge = (
    <Badge variant={meta.variant} tabIndex={0} className="outline-none focus-visible:brightness-90">
      {t(meta.label)}
    </Badge>
  );
  const hint =
    wallet.keySource === "seed"
      ? t("wallets.card.hintSeed", { path: wallet.derivationPath ?? t("wallets.card.unknownPath") })
      : wallet.keySource === "standalone"
        ? t("wallets.card.hintStandalone")
        : wallet.keySource === "contract"
          ? t("wallets.card.hintContract")
          : t("wallets.card.hintWatch");
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-64 text-left leading-snug">{hint}</TooltipContent>
    </Tooltip>
  );
}

interface WalletCardProps {
  wallet: Wallet;
  /** The strategies that take deposits at this address: the card is named after them. */
  strategies?: Strategy[] | undefined;
  onWithdraw: (w: Wallet) => void;
  onReveal: (w: Wallet) => void;
  /** Turn some of its free balances into one asset and send it somewhere. */
  onConvert?: ((w: Wallet) => void) | undefined;
  /** For a wallet no strategy uses: the two ways to put its money to work. */
  onAttach?: ((w: Wallet) => void) | undefined;
  onSweep?: ((w: Wallet) => void) | undefined;
}

export function WalletCard({ wallet, strategies, onWithdraw, onReveal, onConvert, onAttach, onSweep }: WalletCardProps) {
  const t = useT();
  const update = useUpdateWallet();
  const remove = useDeleteWallet();
  const [deleting, setDeleting] = useState(false);
  const [ack, setAck] = useState(false);
  const primary = usePrimaryWallets();
  const setPrimary = useSetPrimaryWallet();
  const isPrimary = primary.data?.primary.some((p) => p.chain === wallet.chain && p.walletId === wallet.id) ?? false;
  const title = strategies?.length ? strategies.map((s) => s.name).join(" · ") : wallet.label;

  return (
    <Card className={cn("min-w-0 rounded-3xl [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(6)]", !wallet.enabled && "opacity-75")}>
      <CardHeader className="grid-cols-[minmax(0,1fr)] gap-3">
        {/* Title block takes what is left; the actions wrap onto their own line instead of pushing past the card edge. */}
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <CardTitle className="flex min-w-0 flex-1 basis-44 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={title}>
              {title}
            </span>
            <ChainBadge chain={wallet.chain} />
          </CardTitle>
          <div className="flex shrink-0 items-center gap-1">
            {wallet.hasKey && !onSweep && (
              <Button variant="outline" size="sm" className="mr-1 h-8" onClick={() => onWithdraw(wallet)}>
                {t("wallets.transfer.button")}
              </Button>
            )}
            <Switch
              checked={wallet.enabled}
              disabled={update.isPending}
              onCheckedChange={(enabled) =>
                update.mutate(
                  { id: wallet.id, enabled },
                  { onSuccess: () => toast.success(enabled ? t("wallets.card.enabled") : t("wallets.card.pausedToast")) },
                )
              }
              aria-label={t(wallet.enabled ? "wallets.card.pause" : "wallets.card.enable", { label: wallet.label })}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={t("wallets.card.actions", { label: wallet.label })}>
                  <EllipsisVerticalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!wallet.hasKey} onSelect={() => onWithdraw(wallet)}>
                  <SendIcon /> {t("wallets.card.withdraw")}
                </DropdownMenuItem>
                {onConvert && (
                  <DropdownMenuItem disabled={!wallet.hasKey} onSelect={() => onConvert(wallet)}>
                    <ArrowRightLeftIcon /> {t("convert.menu")}
                  </DropdownMenuItem>
                )}
                {!isPrimary && wallet.hasKey && wallet.role !== "vault" && (
                  // Where a closed strategy's money is returned to on this chain: the owner's choice, never set by itself.
                  <DropdownMenuItem
                    onSelect={() =>
                      setPrimary.mutate(
                        { chain: wallet.chain, walletId: wallet.id },
                        { onSuccess: () => toast.success(t("wallets.card.primarySet", { label: wallet.label })) },
                      )
                    }
                  >
                    <StarIcon /> {t("wallets.card.setPrimary")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem disabled={!wallet.hasKey} onSelect={() => onReveal(wallet)}>
                  <KeyRoundIcon /> {t("wallets.card.reveal")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                  <Trash2Icon /> {t("strategies.card.delete")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <CardDescription className="flex min-w-0 flex-col gap-1.5">
          {title !== wallet.label && <span className="[overflow-wrap:anywhere]">{t("wallets.card.walletLabel", { label: wallet.label })}</span>}
          <Address value={wallet.address} chain={wallet.chain} head={10} tail={8} />
          <span className="flex flex-wrap gap-1.5">
            {isPrimary && <Badge variant="success">{t("wallets.card.primary")}</Badge>}
            <Badge variant="neutral">{wallet.role === "deposit" ? t("wallets.card.roleDeposit") : t("wallets.card.roleVault")}</Badge>
            <KeySourceBadge wallet={wallet} />
            {wallet.vault && (
              <Badge variant={wallet.vault.deployed ? "success" : "info"}>
                {wallet.vault.deployed ? t("wallets.card.vaultActive") : t("wallets.card.vaultConfirming")}
              </Badge>
            )}
            {!wallet.enabled && <Badge variant="warning">{t("home.brief.paused")}</Badge>}
          </span>
          {wallet.derivationPath && <span className="font-mono text-xs break-all">{wallet.derivationPath}</span>}
          <GasLine wallet={wallet} />
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="mb-2 text-xs font-medium text-muted-foreground">{t("wallets.card.balances")}</p>
        <BalanceList wallet={wallet} />
      </CardContent>
      {(onSweep || onAttach) && (
        <CardFooter className="flex flex-wrap gap-2">
          {onSweep && wallet.hasKey && (
            <Button variant="outline" size="sm" onClick={() => onSweep(wallet)} aria-label={t("wallets.card.sweepAria", { label: wallet.label })}>
              <SendIcon data-icon="inline-start" />
              {t("wallets.card.sweep")}
            </Button>
          )}
          {onAttach && (
            <Button variant="outline" size="sm" onClick={() => onAttach(wallet)} aria-label={t("wallets.card.attachAria", { label: wallet.label })}>
              <LinkIcon data-icon="inline-start" />
              {t("wallets.card.attach")}
            </Button>
          )}
        </CardFooter>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={(o) => {
          setDeleting(o);
          if (!o) setAck(false);
        }}
        title={t("wallets.card.deleteTitle", { label: wallet.label })}
        description={wallet.hasKey ? t("wallets.card.deleteWithKey") : t("wallets.card.deleteWatch")}
        confirmLabel={t("wallets.card.deleteConfirm")}
        destructive
        disabled={wallet.hasKey && !ack}
        pending={remove.isPending}
        onConfirm={async () => {
          await remove.mutateAsync(wallet.id);
          toast.success(t("wallets.card.deleted", { label: wallet.label }));
        }}
      >
        {wallet.hasKey && (
          <Field orientation="horizontal">
            <Checkbox id={`ack-${wallet.id}`} checked={ack} onCheckedChange={(v) => setAck(v === true)} />
            <FieldLabel htmlFor={`ack-${wallet.id}`} className="font-normal">
              {t("wallets.card.ack")}
            </FieldLabel>
          </Field>
        )}
      </ConfirmDialog>
    </Card>
  );
}
