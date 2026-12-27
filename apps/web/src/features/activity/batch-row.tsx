import { type ReactNode, useRef } from "react";
import { Mascot } from "@/components/common/mascot";
import { Notice } from "@/components/common/notice";
import { FuelIcon, RepeatIcon } from "lucide-react";
import { errorCodeOf, type ActivityTrace, type BatchSummary, type BatchWaitReason, type Execution, type TraceLeg } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { STEP_FRESH_MS } from "@/features/live/engine-news";
import { batchOutcome, outcomeMood } from "@/features/live/toast-model";
import { useActivityTrace } from "@/hooks/use-activity";
import { useNow } from "@/hooks/use-market";
import { formatClock, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Lookups } from "./activity-model";
import { availableActions, ExecutionActions, type RowAction } from "./execution-actions";
import { progressMood } from "./batch-mood";
import { BatchProgressLine, showsProgress } from "./batch-progress-line";
import { ErrorGroups, ErrorNotice } from "@/features/help/error-notice";
import { FeedRow } from "./feed-row";
import { ended, legOccurrences } from "./trace-panel";
import { executionLook, FeedLine, GlyphMark, PartyName, SignedAmount, StatusTag, TokenMark, TokenPairMark, healthLook, useSymbol } from "./feed-parts";

interface Props {
  batch: BatchSummary;
  lookups: Lookups;
  open: boolean;
  instantClose: boolean;
  onToggle: (button: HTMLElement) => void;
  onAction: (ex: Execution, action: RowAction) => void;
  /** The batch in full, shown under its lines per asset while it is open. */
  details: ReactNode;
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

/** One batch as one line: the tokens it bought, the strategy and where they went, the total. Opens into one line per asset, then its details. */
export function BatchRow({ batch, lookups, open, instantClose, onToggle, onAction, details }: Props) {
  const t = useT();
  const firstSymbol = useSymbol(batch.chain, batch.tokens[0] ?? null);
  const title =
    batch.buys.total === 1 && firstSymbol ? t("activity.row.bought", { symbol: firstSymbol }) : t.plural("activity.row.boughtMany", batch.buys.total);
  const progress = batch.progress;
  const feedLine = (
    <FeedLine
      mark={<TokenPairMark chain={batch.chain} tokens={batch.tokens} fallback={RepeatIcon} />}
      title={title}
      status={<StatusTag look={healthLook(batch.health)} compact />}
      sub={<BatchSub batch={batch} lookups={lookups} />}
      amount={formatUsd(batch.totalUsd)}
      meta={formatClock(batch.createdAt)}
    />
  );
  const line = showsProgress(progress) ? (
    <span className="flex min-w-0 flex-1 flex-col">
      {feedLine}
      <BatchProgressLine chain={batch.chain} progress={progress} />
    </span>
  ) : (
    feedLine
  );
  return (
    <FeedRow
      testId={`batch-${batch.id}`}
      open={open}
      instantClose={instantClose}
      onToggle={onToggle}
      line={line}
      details={
        <div className="flex flex-col gap-4">
          <BatchAssets batch={batch} onAction={onAction} />
          <div className="border-t border-foreground/10 pt-4">{details}</div>
        </div>
      }
    />
  );
}

/**
 * In the free column beside the first buy: what the engine does with the batch now, as its line says, then once what came of it for
 * whoever saw it go on. A batch that was over before has no mascot.
 */
function BatchMascot({ trace, reason }: { trace: ActivityTrace; reason: BatchWaitReason | undefined }) {
  const now = useNow(15_000);
  const seen = useRef(false);
  // With every buy done, the rest of a thin token's money may still wait for its next slice.
  const goesOn = trace.health === "in_progress" || reason === "liquidity_slice";
  if (goesOn) seen.current = true;
  const out = seen.current && !goesOn ? batchOutcome(trace) : null;
  const transactions = trace.legs.flatMap((l) => (l.delivery.execution ? [l.execution, l.delivery.execution] : [l.execution]));
  const mood = goesOn ? progressMood(reason, transactions) : out && outcomeMood(out);
  if (!mood) return null;
  const fresh = !goesOn || transactions.some((tx) => now.getTime() - Date.parse(tx.updatedAt) < STEP_FRESH_MS);
  return <Mascot mood={mood} live={fresh} className="absolute -top-0.5 -left-16 size-12 sm:-left-17" />;
}

/** The batch's buys, one line per asset, under its row: the same columns, so amounts stay in line with the feed. */
function BatchAssets({ batch, onAction }: { batch: BatchSummary; onAction: (ex: Execution, action: RowAction) => void }) {
  const t = useT();
  const q = useActivityTrace(batch.id, { enabled: true });
  if (q.isPending)
    return (
      <div className="flex flex-col gap-2" role="status" aria-label={t("activity.trace.loading")}>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <Notice
        role="alert"
        tone="danger"
        title={t("activity.trace.loadFailed")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => void q.refetch()}>
            {t("common.tryAgain")}
          </Button>
        }
      />
    );
  const legs = q.data.legs.filter((l) => l.execution.kind === "auto_buy" || l.execution.kind === "gas_topup");
  // The actions column only when a line has something to do, so a phone keeps the room for the figures.
  const withActions = legs.some((l) => lineAction(l) !== null);
  if (legs.length === 0) return <p className="text-muted-foreground">{t("activity.trace.noBuys")}</p>;
  return (
    <div className="flex flex-col gap-2">
      {/* The same failure on several assets reads once, with a count. */}
      <ErrorGroups items={legOccurrences(legs)} />
      <div className="relative">
        <BatchMascot trace={q.data} reason={batch.progress?.wait?.reason} />
        <ul aria-label={t("activity.row.assets")} className="-my-1 flex flex-col">
          {legs.map((leg) => (
            <AssetLine key={leg.execution.id} leg={leg} onAction={onAction} withActions={withActions} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The transaction on an asset's line that can still be acted on: its buy, or the transfer after it. */
function lineAction(leg: TraceLeg): Execution | null {
  const fwd = leg.delivery.execution;
  return availableActions(leg.execution).length > 0 ? leg.execution : fwd && availableActions(fwd).length > 0 ? fwd : null;
}

function AssetLine({ leg, onAction, withActions }: { leg: TraceLeg; onAction: (ex: Execution, action: RowAction) => void; withActions: boolean }) {
  const t = useT();
  const ex = leg.execution;
  const symbol = useSymbol(ex.chain, ex.assetOut);
  const gas = ex.kind === "gas_topup";
  const out = ex.status === "confirmed" ? (ex.actualOut ?? ex.expectedOut) : null;
  // A buy that worked but whose transfer did not is still a problem on this line.
  const fwd = leg.delivery.execution;
  const look = executionLook(ex.status) ?? (fwd ? executionLook(fwd.status) : null);
  const actionable = lineAction(leg);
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
          <span className={cn("text-sm", gas ? "truncate" : "shrink-0")}>{gas ? t("status.kind.gas_topup") : (symbol ?? "—")}</span>
          <StatusTag look={look} compact />
          {ex.error && ex.status !== "confirmed" && ex.status !== "cancelled" && (
            <ErrorNotice
              variant="icon"
              // A phone keeps the room for the figures: the groups above and the steps below name it.
              className="max-sm:hidden"
              code={ex.dvfCode !== undefined ? ex.dvfCode : errorCodeOf(ex.error, ex.errorCode)}
              details={[ex.error]}
              lastAt={ex.updatedAt}
              tone={ex.status === "failed" ? "auto" : "muted"}
              over={ended(ex.status)}
            />
          )}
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
      {withActions && (
        <span className="flex w-8 shrink-0 items-center justify-center">{actionable && <ExecutionActions execution={actionable} onAction={onAction} />}</span>
      )}
    </li>
  );
}
