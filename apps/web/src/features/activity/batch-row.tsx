import { useId, useState, type ReactNode } from "react";
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, ClockIcon, RepeatIcon, TriangleAlertIcon } from "lucide-react";
import type { BatchSummary, Execution } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { formatUsd, shortMiddle, timeAgo } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { RowAction } from "./execution-actions";
import { HEALTH_TONE, TracePanel } from "./trace-panel";

interface Props {
  batch: BatchSummary;
  onAction?: (ex: Execution, action: RowAction) => void;
}

/**
 * One batch as one line: what funded it, how many buys, where it ended up. Opens in place into the whole
 * path (funded by, batch, buys, delivery) without leaving the page.
 */
export function BatchRow({ batch, onAction }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const unfinished = batch.buys.confirmed < batch.buys.total && batch.buys.total > 1;
  const showError = batch.error && (batch.health === "failed" || batch.health === "partial" || batch.health === "stopped");

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-16 w-full items-center gap-3 rounded-lg py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="flex w-9 shrink-0 items-center justify-center sm:w-12">
          {batch.tokens.length > 0 ? (
            <>
              <TokenStack chain={batch.chain} tokens={batch.tokens} max={batch.tokens.length <= 2 ? 2 : 1} size="sm" className="sm:hidden" />
              <TokenStack chain={batch.chain} tokens={batch.tokens} max={batch.tokens.length <= 3 ? 3 : 2} size="sm" className="hidden sm:inline-flex" />
            </>
          ) : (
            <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <RepeatIcon className="size-4" aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium">
            <Funding batch={batch} />
            <Arrow />
            <span>
              {unfinished
                ? t("activity.trace.row.buysDone", { done: batch.buys.confirmed, total: batch.buys.total })
                : t.plural("activity.trace.row.buys", batch.buys.total)}
            </span>
            <DeliveryLine batch={batch} />
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <ChainIcon chain={batch.chain} size={12} />
            <span className="truncate">
              {batch.strategyName ?? t("live.deletedStrategy")}
              {batch.simulated && t("activity.paperSuffix")}
            </span>
          </span>
          {showError && (
            <span className={cn("line-clamp-2 text-xs break-words", batch.health === "failed" ? "text-danger" : "text-muted-foreground")}>{batch.error}</span>
          )}
          <span className="mt-0.5 flex items-center gap-2 sm:hidden">
            <Totals batch={batch} />
          </span>
        </span>
        <span className="hidden shrink-0 flex-col items-end gap-1 text-right sm:flex">
          <Totals batch={batch} stacked />
        </span>
        <ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!open} className="pb-4 sm:pl-15">
        {open && <TracePanel id={batch.id} onAction={onAction} />}
      </div>
    </li>
  );
}

/** Amount, status and age. Beside the row on wide screens, under the sentence on narrow ones. */
function Totals({ batch, stacked = false }: { batch: BatchSummary; stacked?: boolean }) {
  const t = useT();
  const status = batch.health !== "completed" && <Badge variant={HEALTH_TONE[batch.health]}>{t(`activity.trace.health.${batch.health}`)}</Badge>;
  const age = (
    <time dateTime={batch.createdAt} className="text-xs text-muted-foreground tabular-nums">
      {timeAgo(batch.createdAt)}
    </time>
  );
  const usd = <span className="text-sm tabular-nums">{formatUsd(batch.totalUsd)}</span>;
  return stacked ? (
    <>
      {usd}
      <span className="flex items-center gap-1.5">
        {status}
        {age}
      </span>
    </>
  ) : (
    <>
      {usd}
      {status}
      {age}
    </>
  );
}

function Arrow() {
  const t = useT();
  return <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" aria-label={t("activity.arrowTo")} />;
}

/** "21.36 USDT deposit", "40 USDC from wallet balance", "3 sources". */
function Funding({ batch }: { batch: BatchSummary }) {
  const rich = useRich();
  const t = useT();
  const [only] = batch.sources;
  if (!only || batch.sources.length > 1) {
    const count = batch.sources.reduce((n, s) => n + s.count, 0);
    return <span>{t.plural("activity.trace.row.fundSources", count)}</span>;
  }
  const amount = <TokenAmount chain={batch.chain} asset={only.asset} amount={only.amount} />;
  if (only.kind === "wallet") return <span>{rich("activity.trace.row.fundWallet", { amount })}</span>;
  if (only.kind === "returned") return <span>{rich("activity.trace.row.fundReturned", { amount })}</span>;
  return <span>{only.count > 1 ? rich("activity.trace.row.fundDeposits", { amount }) : rich("activity.trace.row.fundDeposit", { amount })}</span>;
}

/** The last leg of the sentence: "delivered to Cold wallet ✓", "kept on Deposits", "delivery failed". Nothing when there is nothing to say. */
function DeliveryLine({ batch }: { batch: BatchSummary }) {
  const t = useT();
  const d = batch.delivery;
  const dest = d.label ?? (d.address ? shortMiddle(d.address, 6, 4) : t("activity.trace.delivery.unnamed"));
  let tone: "success" | "info" | "danger" | "muted" | null = null;
  let text: string | null = null;

  if (d.mode === "direct") {
    // The swap itself paid the destination: there is no second transaction to wait for or to fail.
    const pending = d.waiting + d.inTransit;
    if (d.failed > 0) [tone, text] = ["danger", t("activity.trace.row.deliveryFailed", { dest })];
    else if (pending > 0) [tone, text] = ["muted", t("activity.trace.row.willPayDirect", { dest })];
    else if (d.delivered > 0)
      [tone, text] = ["success", d.direct === d.delivered ? t("activity.trace.row.paidDirect", { dest }) : t("activity.trace.row.deliveredTo", { dest })];
  } else if (d.mode === "forward") {
    const expected = d.delivered + d.inTransit + d.waiting + d.failed;
    if (d.failed > 0) [tone, text] = ["danger", t("activity.trace.row.deliveryFailed", { dest })];
    else if (expected > 0 && d.delivered === expected) [tone, text] = ["success", t("activity.trace.row.deliveredTo", { dest })];
    else if (d.inTransit > 0 || d.delivered > 0) [tone, text] = ["info", t("activity.trace.row.sendingTo", { dest })];
    else if (d.waiting > 0) [tone, text] = ["muted", t("activity.trace.row.waitingFor", { dest })];
  } else if (d.mode === "hold") {
    if (d.kept > 0 && d.waiting === 0) [tone, text] = ["success", t("activity.trace.row.keptOn", { wallet: d.label ?? t("activity.trace.delivery.unnamed") })];
    else if (d.waiting > 0) [tone, text] = ["muted", t("activity.trace.row.willKeepOn", { wallet: d.label ?? t("activity.trace.delivery.unnamed") })];
  }
  if (!tone || !text) return null;

  const icon: ReactNode =
    tone === "success" ? (
      <CheckIcon className="size-3.5" />
    ) : tone === "danger" ? (
      <TriangleAlertIcon className="size-3.5" />
    ) : (
      <ClockIcon className="size-3.5" />
    );
  return (
    <>
      <Arrow />
      <span
        className={cn(
          "inline-flex items-center gap-1",
          tone === "success" && "text-success",
          tone === "danger" && "text-danger",
          tone === "info" && "text-info",
          tone === "muted" && "text-muted-foreground",
        )}
      >
        {text}
        {icon}
      </span>
    </>
  );
}
