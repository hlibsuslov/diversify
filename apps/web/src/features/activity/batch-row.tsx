import { useId, useState } from "react";
import { ChevronDownIcon, FuelIcon, RepeatIcon } from "lucide-react";
import type { BatchSummary, Execution, TraceLeg } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useActivityTrace } from "@/hooks/use-activity";
import { formatClock, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Lookups } from "./activity-model";
import { FeedRow } from "./activity-row";
import { availableActions, ExecutionActions, type RowAction } from "./execution-actions";
import { executionLook, FeedLine, GlyphMark, PartyName, SignedAmount, StatusTag, TokenMark, TokenPairMark, healthLook, useSymbol } from "./feed-parts";

interface Props {
  batch: BatchSummary;
  lookups: Lookups;
  onOpen: (opener: HTMLElement) => void;
  onAction: (ex: Execution, action: RowAction) => void;
}

/** Where a batch's tokens went, as the end of "Strategy → …": a destination, the wallet that keeps them, or nothing to say. */
function BatchSub({ batch, lookups }: { batch: BatchSummary; lookups: Lookups }) {
  const t = useT();
  const d = batch.delivery;
  const to =
    (d.mode === "direct" || d.mode === "forward") && d.address ? (
      <PartyName party={lookups.party(batch.chain, d.address)} />
    ) : d.mode === "hold" && d.label ? (
      <span className="truncate">{d.label}</span>
    ) : null;
  // The destination keeps its room; the strategy's name gives way first.
  return (
    <>
      <span className={cn("min-w-[3ch] truncate", to && "max-sm:hidden")}>{batch.strategyName ?? t("live.deletedStrategy")}</span>
      {to && (
        <span className="flex min-w-0 items-center gap-1 sm:max-w-[65%] sm:shrink-0">
          <span aria-hidden="true" className="shrink-0">
            →
          </span>
          <span className="sr-only">{t("activity.arrowTo")}</span>
          {to}
        </span>
      )}
      {batch.simulated && <span className="shrink-0">{t("activity.paperSuffix")}</span>}
    </>
  );
}

/** One batch as one line: the tokens it bought, the strategy and where they went, the total. Opens into one line per asset. */
export function BatchRow({ batch, lookups, onOpen, onAction }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const firstSymbol = useSymbol(batch.chain, batch.tokens[0] ?? null);
  const title =
    batch.buys.total === 1 && firstSymbol ? t("activity.row.bought", { symbol: firstSymbol }) : t.plural("activity.row.boughtMany", batch.buys.total);
  const line = (
    <FeedLine
      mark={<TokenPairMark chain={batch.chain} tokens={batch.tokens} fallback={RepeatIcon} />}
      title={title}
      status={<StatusTag look={healthLook(batch.health)} compact />}
      sub={<BatchSub batch={batch} lookups={lookups} />}
      amount={formatUsd(batch.totalUsd)}
      meta={formatClock(batch.createdAt)}
    />
  );
  return (
    <FeedRow
      testId={`batch-${batch.id}`}
      onOpen={onOpen}
      line={line}
      trailing={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t("activity.row.eachAsset", { title })}
          onClick={() => setOpen((v) => !v)}
        >
          <ChevronDownIcon className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </Button>
      }
      below={
        <div id={panelId} hidden={!open}>
          {open && <BatchAssets batch={batch} onAction={onAction} />}
        </div>
      }
    />
  );
}

/** The batch's buys, one line per asset, under its row: the same columns, so amounts stay in line with the feed. */
function BatchAssets({ batch, onAction }: { batch: BatchSummary; onAction: (ex: Execution, action: RowAction) => void }) {
  const t = useT();
  const q = useActivityTrace(batch.id, { enabled: true });
  if (q.isPending)
    return (
      <div className="flex flex-col gap-2 pb-3 pl-13" role="status" aria-label={t("activity.trace.loading")}>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <p className="flex items-center gap-3 pb-3 pl-13 text-sm" role="alert">
        <span className="text-danger">{t("activity.trace.loadFailed")}</span>
        <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
          {t("common.tryAgain")}
        </Button>
      </p>
    );
  const legs = q.data.legs.filter((l) => l.execution.kind === "auto_buy" || l.execution.kind === "gas_topup");
  if (legs.length === 0) return <p className="pb-3 pl-13 text-sm text-muted-foreground">{t("activity.trace.noBuys")}</p>;
  return (
    <ul aria-label={t("activity.row.assets")} className="flex flex-col border-t border-dashed pb-2 pl-13">
      {legs.map((leg) => (
        <AssetLine key={leg.execution.id} leg={leg} onAction={onAction} />
      ))}
    </ul>
  );
}

function AssetLine({ leg, onAction }: { leg: TraceLeg; onAction: (ex: Execution, action: RowAction) => void }) {
  const t = useT();
  const ex = leg.execution;
  const symbol = useSymbol(ex.chain, ex.assetOut);
  const gas = ex.kind === "gas_topup";
  const out = ex.status === "confirmed" ? (ex.actualOut ?? ex.expectedOut) : null;
  // A buy that worked but whose transfer did not is still a problem on this line.
  const fwd = leg.delivery.execution;
  const look = executionLook(ex.status) ?? (fwd ? executionLook(fwd.status) : null);
  const actionable = availableActions(ex).length > 0 ? ex : fwd && availableActions(fwd).length > 0 ? fwd : null;
  return (
    <li className="flex min-h-11 items-center gap-1 py-1">
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {gas ? (
          <GlyphMark icon={FuelIcon} small />
        ) : ex.assetOut ? (
          <TokenMark chain={ex.chain} asset={ex.assetOut} small />
        ) : (
          <GlyphMark icon={RepeatIcon} small />
        )}
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-sm">{gas ? t("status.kind.gas_topup") : (symbol ?? "—")}</span>
          <StatusTag look={look} compact />
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="text-sm tabular-nums">
            {out ? (
              <SignedAmount chain={ex.chain} asset={ex.assetOut} amount={out} sign="+" short />
            ) : (
              <SignedAmount chain={ex.chain} asset={ex.assetIn} amount={ex.amountIn} sign={null} short />
            )}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(ex.usdValue)}</span>
        </span>
      </span>
      <span className="flex w-8 shrink-0 items-center justify-center">{actionable && <ExecutionActions execution={actionable} onAction={onAction} />}</span>
    </li>
  );
}
