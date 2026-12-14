import { ArrowDownToLineIcon, ArrowUpRightIcon, ChevronDownIcon, CoinsIcon, FuelIcon, RepeatIcon } from "lucide-react";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import { useId, useState, type ComponentType, type SVGProps } from "react";
import { CHAINS, formatUnits, type Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Address } from "@/components/common/address";
import { ChainIcon } from "@/components/common/chain-icon";
import { DepositStatusBadge, ExecutionStatusBadge } from "@/components/common/status-badges";
import { TokenAmount } from "@/components/common/token-amount";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { formatDateTime, formatUsd, timeAgo } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ExecutionActions, type RowAction } from "./execution-actions";
import { ExecutionSwap } from "./execution-swap";
import { TracePanel } from "./trace-panel";

export interface Lookups {
  wallet: (id: string) => string | undefined;
  strategy: (id: string | null) => string | undefined;
  /** Label of an address-book entry, if the address is in the book. */
  destination: (address: string | null) => string | undefined;
}

const ICON: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = {
  deposit: ArrowDownToLineIcon,
  auto_buy: RepeatIcon,
  manual_buy: RepeatIcon,
  forward: WalletForwardIcon,
  withdraw: ArrowUpRightIcon,
  gas_topup: FuelIcon,
  close_accounts: CoinsIcon,
};

interface Props {
  item: Exclude<FeedItem, { kind: "batch" }>;
  lookups: Lookups;
  compact?: boolean;
  onAction?: (ex: Execution, action: RowAction) => void;
}

/** One line of the timeline: what happened, to what, and how it ended. */
export function ActivityRow({ item, lookups, compact = false, onAction }: Props) {
  const t = useT();
  const rich = useRich();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const kind = item.kind === "deposit" ? "deposit" : item.execution.kind;
  const Icon = ICON[kind] ?? RepeatIcon;
  const chain = item.kind === "deposit" ? item.deposit.chain : item.execution.chain;
  const time = compact ? timeAgo(item.at) : formatDateTime(item.at);
  // Buys and forwards that came out of a batch can show the whole batch they belong to.
  const traceable = !compact && item.kind === "execution" && (item.execution.batchId !== null || item.execution.parentId !== null);

  let title: React.ReactNode;
  let sub: React.ReactNode;
  let right: React.ReactNode;
  let status: React.ReactNode;
  let error: string | null = null;
  let tx: { hash: string; chain: typeof chain } | null = null;

  if (item.kind === "deposit") {
    const d = item.deposit;
    title = (
      <span className="inline-flex flex-wrap items-center gap-x-1.5">
        {t("activity.deposit")} <TokenAmount chain={d.chain} asset={d.asset} amount={d.amount} />
      </span>
    );
    sub = (
      <>
        {lookups.wallet(d.walletId) ?? t("activity.walletFallback")}
        {d.simulated && t("status.test")}
      </>
    );
    right = formatUsd(d.usdValue);
    status = d.status === "confirmed" ? null : <DepositStatusBadge status={d.status} />;
    if (!d.simulated) tx = { hash: d.txHash, chain: d.chain };
  } else {
    const ex = item.execution;
    const strategy = lookups.strategy(ex.strategyId);
    if (ex.kind === "forward" || ex.kind === "withdraw") {
      const dest = lookups.destination(ex.toAddress);
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {rich(ex.kind === "forward" ? "activity.sent" : "activity.withdrew", {
            amount: <TokenAmount chain={ex.chain} asset={ex.assetIn} amount={ex.amountIn} />,
            dest: dest ?? t("activity.anAddress"),
          })}
        </span>
      );
    } else if (ex.kind === "close_accounts") {
      // The rent that came back once it is known, else what the accounts held.
      const coin = CHAINS[ex.chain];
      title = t("activity.reclaimed", {
        amount: formatUnits(ex.actualOut ?? ex.amountIn, coin.nativeDecimals, coin.nativeDecimals),
        symbol: coin.nativeSymbol,
      });
    } else if (ex.kind === "gas_topup") {
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {t("status.kind.gas_topup")} <ExecutionSwap execution={ex} />
        </span>
      );
    } else {
      title = <ExecutionSwap execution={ex} />;
    }
    sub = (
      <>
        {strategy ?? (ex.kind === "manual_buy" ? t("activity.manual") : (lookups.wallet(ex.walletId) ?? ""))}
        {ex.mode === "paper" && t("activity.paperSuffix")}
        {ex.delivery === "direct" && ex.toAddress && t("activity.paidTo", { dest: lookups.destination(ex.toAddress) ?? t("activity.anAddress") })}
      </>
    );
    right = formatUsd(ex.usdValue);
    status = ex.status === "confirmed" ? null : <ExecutionStatusBadge status={ex.status} />;
    error = ex.error;
    if (ex.txHash) tx = { hash: ex.txHash, chain: ex.chain };
  }

  const execution = item.kind === "execution" ? item.execution : null;
  return (
    <li>
      <div className="flex min-h-16 items-center gap-3 py-3">
        <span className="flex w-9 shrink-0 items-center justify-center sm:w-12">
          <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="text-sm font-medium">{title}</div>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <ChainIcon chain={chain} size={12} />
            <span className="truncate">{sub}</span>
            {!compact && tx && <Address value={tx.hash} chain={tx.chain} kind="tx" head={6} tail={4} className="hidden sm:inline-flex" />}
          </p>
          {error && <p className={cn("line-clamp-2 text-xs break-words", execution?.status === "failed" ? "text-danger" : "text-muted-foreground")}>{error}</p>}
          {/* Narrow screens: amount, status and time go under the sentence instead of squeezing it. */}
          <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground sm:hidden">
            <span className="text-sm text-foreground tabular-nums">{right}</span>
            {status}
            <time dateTime={item.at} className="tabular-nums">
              {time}
            </time>
          </p>
        </div>
        <div className="hidden shrink-0 flex-col items-end gap-1 text-right sm:flex">
          <span className="text-sm tabular-nums">{right}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {status}
            <time dateTime={item.at} className="tabular-nums">
              {time}
            </time>
          </span>
        </div>
        {(onAction || traceable) && (
          <div className="flex shrink-0 items-center">
            {traceable && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-expanded={open}
                aria-controls={panelId}
                aria-label={t("activity.trace.pathOf")}
                onClick={() => setOpen((v) => !v)}
              >
                <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
              </Button>
            )}
            {onAction && (
              <div className="flex size-7 items-center justify-center">{execution && <ExecutionActions execution={execution} onAction={onAction} />}</div>
            )}
          </div>
        )}
      </div>
      {traceable && execution && (
        <div id={panelId} hidden={!open} className="pb-4 sm:pl-15">
          {open && <TracePanel id={execution.id} onAction={onAction} />}
        </div>
      )}
    </li>
  );
}
