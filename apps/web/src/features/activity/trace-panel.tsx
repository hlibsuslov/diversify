import type { ReactNode } from "react";
import { groupSources, type SourceLine } from "./source-groups";
import { ArrowDownToLineIcon, ArrowRightIcon, FuelIcon, Undo2Icon, WalletIcon } from "lucide-react";
import {
  batchHealth,
  CASH,
  NATIVE,
  type ActivityTrace,
  type BatchHealth,
  type Execution,
  type TraceDelivery,
  type TraceLeg,
  type TraceSource,
} from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Address } from "@/components/common/address";
import { ExecutionStatusBadge } from "@/components/common/status-badges";
import { AssetSymbol, TokenAmount } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { useActivityTrace } from "@/hooks/use-activity";
import { ApiError } from "@/lib/api";
import { dexName } from "@/lib/chains";
import { formatDateTime, formatPct, formatPriceUsd, formatUsd } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ExecutionActions, type RowAction } from "./execution-actions";
import { ExecutionSwap } from "./execution-swap";

type Tone = "success" | "warning" | "danger" | "info" | "neutral";
type OnAction = (ex: Execution, action: RowAction) => void;

const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", info: "bg-info", neutral: "bg-muted-foreground/40" };
export const HEALTH_TONE: Record<BatchHealth, Tone> = { completed: "success", in_progress: "info", partial: "warning", failed: "danger", stopped: "neutral" };
const DELIVERY_TONE: Record<TraceDelivery["state"], Tone> = {
  delivered: "success",
  kept: "success",
  in_transit: "info",
  waiting: "neutral",
  failed: "danger",
  cancelled: "neutral",
  none: "neutral",
};

function deliveryTone(deliveries: TraceDelivery[]): Tone {
  const states = new Set(deliveries.map((d) => d.state));
  if (states.has("failed")) return "danger";
  if (states.has("in_transit") || states.has("waiting")) return "info";
  return states.has("delivered") || states.has("kept") ? "success" : "neutral";
}

/** The whole path of one batch, top to bottom: what funded it, what it was, what it bought, where it went. */
export function TracePanel({ id, onAction }: { id: string; onAction?: OnAction }) {
  const t = useT();
  const q = useActivityTrace(id, { enabled: true });

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-2 py-1" role="status" aria-label={t("activity.trace.loading")}>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (q.isError) {
    const message = q.error instanceof ApiError || q.error instanceof Error ? q.error.message : t("common.unknownError");
    return (
      <div className="flex flex-wrap items-center gap-3 py-1 text-sm" role="alert">
        <span className="text-danger">{t("activity.trace.loadFailed")}</span>
        <span className="text-muted-foreground">{message}</span>
        <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
          {t("common.tryAgain")}
        </Button>
      </div>
    );
  }
  return <Timeline trace={q.data} onAction={onAction} />;
}

function Timeline({ trace, onAction }: { trace: ActivityTrace; onAction: OnAction | undefined }) {
  const t = useT();
  const { batch, sources, legs } = trace;
  const buys = legs.filter((l) => l.execution.kind === "auto_buy");
  const gas = legs.filter((l) => l.execution.kind === "gas_topup");
  const deliveries = buys.map((l) => l.delivery).filter((d) => d.mode !== "none");
  const testNote = batch.simulated ? t("activity.trace.plan.test") : null;

  return (
    <ol className="flex flex-col">
      <Step title={t("activity.trace.funded")} tone="neutral">
        {sources.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">{t("activity.trace.src.none")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {groupSources(sources).map((line) =>
              line.kind === "one" ? (
                <SourceRow key={line.source.id} source={line.source} chain={batch.chain} />
              ) : (
                <ReturnedGroup key={`returned:${line.asset}`} line={line} chain={batch.chain} />
              ),
            )}
          </ul>
        )}
      </Step>

      <Step
        title={t("activity.trace.batch")}
        tone="neutral"
        meta={
          <time dateTime={batch.createdAt} className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(batch.createdAt)}
          </time>
        }
      >
        <BatchInfo trace={trace} note={testNote} />
      </Step>

      <Step
        title={t("activity.trace.buysTitle")}
        meta={buys.length > 0 ? <span className="text-xs text-muted-foreground tabular-nums">{buys.length}</span> : undefined}
        tone={buys.length + gas.length === 0 ? "neutral" : HEALTH_TONE[batchHealth([...gas, ...buys].map((l) => l.execution))]}
      >
        {buys.length + gas.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">{t("activity.trace.noBuys")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {[...gas, ...buys].map((l) => (
              <LegRow key={l.execution.id} leg={l} onAction={onAction} />
            ))}
          </ul>
        )}
      </Step>

      {deliveries.length > 0 && (
        <Step title={t("activity.trace.deliveryTitle")} tone={deliveryTone(deliveries)} last>
          <Delivery legs={buys} chain={batch.chain} onAction={onAction} />
        </Step>
      )}
    </ol>
  );
}

function Step({ title, tone, meta, last = false, children }: { title: string; tone: Tone; meta?: ReactNode; last?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex w-2.5 shrink-0 flex-col items-center" aria-hidden="true">
        <span className={cn("mt-1 size-2.5 rounded-full", DOT[tone])} />
        {!last && <span className="mt-1 w-px flex-1 bg-foreground/15" />}
      </span>
      <div className={cn("min-w-0 flex-1", !last && "pb-4")}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
          {meta}
        </div>
        {children}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- funded by

const SOURCE_ICON = { deposit: ArrowDownToLineIcon, wallet: WalletIcon, returned: Undo2Icon } as const;

/** Several returns of one asset as one line ("Returned from 12 held-back buys, 12 × $0.19"), each one listed when opened. */
function ReturnedGroup({ line, chain }: { line: Extract<SourceLine, { kind: "returned" }>; chain: ActivityTrace["batch"]["chain"] }) {
  const t = useT();
  const rich = useRich();
  const Icon = SOURCE_ICON.returned;
  return (
    <li className="py-1.5 first:pt-1">
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-muted-foreground">{t("activity.trace.src.returnedMany", { count: line.items.length })}</span>
          <TokenAmount chain={chain} asset={line.asset} amount={line.total} className="font-medium" />
          {line.usdValue !== null && <span className="text-muted-foreground tabular-nums">{formatUsd(line.usdValue)}</span>}
          {line.each !== null && (
            <span className="text-xs text-muted-foreground">
              {rich("activity.trace.src.eachOf", {
                count: line.items.length,
                amount: <TokenAmount chain={chain} asset={line.asset} amount={line.each} icon={false} />,
              })}
            </span>
          )}
          <span className="text-xs text-primary underline-offset-2 group-open:hidden hover:underline">{t("activity.trace.src.showEach")}</span>
        </summary>
        <ul className="mt-1 flex flex-col divide-y divide-border/60 pl-5.5">
          {line.items.map((s) => (
            <SourceRow key={s.id} source={s} chain={chain} />
          ))}
        </ul>
      </details>
    </li>
  );
}

function SourceRow({ source: s, chain }: { source: TraceSource; chain: ActivityTrace["batch"]["chain"] }) {
  const t = useT();
  const rich = useRich();
  const Icon = SOURCE_ICON[s.kind];
  const d = s.deposit;
  // The strategy takes a share of a deposit: say which share when it is not all of it.
  const pct = d && BigInt(d.amount) > 0n ? Number((BigInt(s.amount) * 10_000n) / BigInt(d.amount)) / 100 : 100;
  return (
    <li className="flex flex-col gap-0.5 py-1.5 first:pt-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-muted-foreground">{t(`activity.trace.src.${s.kind}`)}</span>
        <TokenAmount chain={chain} asset={s.asset} amount={s.amount} className="font-medium" />
        {s.usdValue !== null && <span className="text-muted-foreground tabular-nums">{formatUsd(s.usdValue)}</span>}
        {d && pct < 99.99 && (
          <span className="text-xs text-muted-foreground">
            {rich("activity.trace.src.partOf", {
              pct: formatPct(pct, { digits: Number.isInteger(pct) ? 0 : 1 }),
              amount: <TokenAmount chain={chain} asset={d.asset} amount={d.amount} icon={false} />,
            })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-5.5 text-xs text-muted-foreground">
        {d && d.fromAddress && (
          <span className="inline-flex min-w-0 items-center gap-1">
            {t("activity.trace.src.from")} <Address value={d.fromAddress} chain={d.chain} kind="address" head={6} tail={4} />
          </span>
        )}
        {d && !d.simulated && (
          <span className="inline-flex min-w-0 items-center gap-1">
            {t("activity.trace.src.tx")} <Address value={d.txHash} chain={d.chain} kind="tx" head={6} tail={4} />
          </span>
        )}
        {d && (
          <time dateTime={d.detectedAt} className="tabular-nums">
            {formatDateTime(d.detectedAt)}
          </time>
        )}
        {d?.simulated && <span>{t("activity.trace.src.test")}</span>}
        {s.kind === "wallet" && <span>{t("activity.trace.src.walletNote")}</span>}
        {s.kind === "returned" && (
          <span className="break-words">{s.reason ? t("activity.trace.src.returnedWhy", { reason: s.reason }) : t("activity.trace.src.returnedNoReason")}</span>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- batch

function BatchInfo({ trace, note }: { trace: ActivityTrace; note: string | null }) {
  const t = useT();
  const { batch } = trace;
  const { plan } = batch;
  const facts = [
    plan.legs.length > 0 ? t.plural("activity.trace.plan.tokens", plan.legs.length) : null,
    trace.legs.some((l) => l.execution.kind === "gas_topup") ? t("activity.trace.plan.gas") : null,
    plan.cashKeptUsd > 0 ? t("activity.trace.plan.cash", { amount: formatUsd(plan.cashKeptUsd) }) : null,
    plan.feeEstimateUsd !== null ? t("activity.trace.plan.fee", { amount: formatUsd(plan.feeEstimateUsd) }) : null,
    note,
  ].filter((f): f is string => f !== null);
  return (
    <div className="flex flex-col gap-1.5 py-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <p className="min-w-0 text-sm">
          <span className="font-medium">{batch.strategyName ?? t("live.deletedStrategy")}</span>
          {batch.basketName && <span className="text-muted-foreground">{` · ${batch.basketName}`}</span>}
        </p>
        <span className="text-sm font-medium tabular-nums">{formatUsd(batch.totalUsd)}</span>
      </div>
      {plan.legs.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {plan.legs.map((l) => (
            <li key={l.asset} className="inline-flex items-center gap-1.5 rounded-md bg-muted px-1.5 py-0.5 text-xs">
              {l.asset === CASH ? (
                <span className="font-medium">{t("activity.trace.plan.stablecoins")}</span>
              ) : (
                <AssetSymbol chain={batch.chain} asset={l.asset} />
              )}
              <span className="text-muted-foreground tabular-nums">{formatPct(l.shareBps / 100, { digits: l.shareBps % 100 === 0 ? 0 : 1 })}</span>
            </li>
          ))}
        </ul>
      )}
      {facts.length > 0 && <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- buys

function LegRow({ leg, onAction }: { leg: TraceLeg; onAction: OnAction | undefined }) {
  const t = useT();
  const rich = useRich();
  const ex = leg.execution;
  const gas = ex.kind === "gas_topup";
  return (
    <li className="flex items-start gap-2 py-2 first:pt-1">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium">
          {gas && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <FuelIcon className="size-3.5" aria-hidden="true" />
              {t("status.kind.gas_topup")}
            </span>
          )}
          <ExecutionSwap execution={ex} />
        </div>
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
          {leg.priceUsd !== null && <span className="tabular-nums">{t("activity.trace.leg.at", { price: formatPriceUsd(leg.priceUsd) })}</span>}
          {ex.dex && <span>{dexName(ex.dex)}</span>}
          {ex.usdValue !== null && <span className="tabular-nums">{formatUsd(ex.usdValue)}</span>}
          {ex.feeUsd !== null && <span className="tabular-nums">{t("activity.trace.leg.fee", { amount: formatUsd(ex.feeUsd) })}</span>}
          {ex.approveFeeNative && (
            <span className="tabular-nums">
              {rich("activity.trace.leg.approve", { amount: <TokenAmount chain={ex.chain} asset={NATIVE} amount={ex.approveFeeNative} icon={false} /> })}
            </span>
          )}
          {ex.rentNative && (
            <span className="tabular-nums" title={t("activity.trace.direct.rentNote")}>
              {rich("activity.trace.leg.rent", { amount: <TokenAmount chain={ex.chain} asset={NATIVE} amount={ex.rentNative} icon={false} /> })}
            </span>
          )}
          {ex.txHash && <Address value={ex.txHash} chain={ex.chain} kind="tx" head={6} tail={4} />}
        </p>
        {ex.error && <p className={cn("line-clamp-3 text-xs break-words", ex.status === "failed" ? "text-danger" : "text-muted-foreground")}>{ex.error}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <ExecutionStatusBadge status={ex.status} />
        {onAction && <ExecutionActions execution={ex} onAction={onAction} />}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- delivery

function DeliveryBadge({ state }: { state: TraceDelivery["state"] }) {
  const t = useT();
  return <Badge variant={DELIVERY_TONE[state]}>{t(`activity.trace.delivery.${state}`)}</Badge>;
}

function Delivery({ legs, chain, onAction }: { legs: TraceLeg[]; chain: ActivityTrace["batch"]["chain"]; onAction: OnAction | undefined }) {
  const paidDirect = legs.filter((l) => l.delivery.mode === "direct");
  const forwarded = legs.filter((l) => l.delivery.mode === "forward");
  const kept = legs.filter((l) => l.delivery.mode === "hold" && l.delivery.state === "kept");
  const waiting = legs.filter((l) => l.delivery.mode === "hold" && l.delivery.state === "waiting");
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {paidDirect.map((l) => (
        <DirectRow key={l.execution.id} leg={l} chain={chain} />
      ))}
      {forwarded.map((l) => (
        <ForwardRow key={l.execution.id} leg={l} chain={chain} onAction={onAction} />
      ))}
      {kept.length > 0 && <KeptRow legs={kept} chain={chain} state="kept" />}
      {waiting.length > 0 && <KeptRow legs={waiting} chain={chain} state="waiting" />}
    </ul>
  );
}

/** A buy whose swap paid the destination itself: one transaction, no transfer after it. Says plainly whether the amount was measured. */
function DirectRow({ leg, chain }: { leg: TraceLeg; chain: ActivityTrace["batch"]["chain"] }) {
  const t = useT();
  const rich = useRich();
  const d = leg.delivery;
  const ex = leg.execution;
  const out = ex.actualOut ?? ex.expectedOut;
  const done = d.state === "delivered";
  const amount = out && ex.assetOut ? <TokenAmount chain={chain} asset={ex.assetOut} amount={out} /> : null;
  return (
    <li className="flex items-start gap-2 py-2 first:pt-1">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium">
          {amount ?? <AssetSymbol chain={chain} asset={ex.assetOut} />}
          <ArrowRightIcon className="size-3 text-muted-foreground" aria-label={t("activity.arrowTo")} />
          {d.label ? (
            <span>{d.label}</span>
          ) : d.address ? (
            <Address value={d.address} chain={chain} kind="address" head={6} tail={4} className="font-normal" />
          ) : (
            <span>{t("activity.trace.delivery.unnamed")}</span>
          )}
        </div>
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
          {d.label && d.address && <Address value={d.address} chain={chain} kind="address" head={6} tail={4} />}
          <span>{t("activity.trace.direct.noTransfer")}</span>
          {done && out && ex.assetOut && (
            <span>
              {rich(d.measured === false ? "activity.trace.direct.minimum" : "activity.trace.direct.received", {
                amount: <TokenAmount chain={chain} asset={ex.assetOut} amount={out} icon={false} />,
              })}
            </span>
          )}
          {ex.txHash && <Address value={ex.txHash} chain={chain} kind="tx" head={6} tail={4} />}
        </p>
        {d.reason && (
          <p className={cn("line-clamp-3 text-xs break-words", d.state === "cancelled" || d.state === "waiting" ? "text-muted-foreground" : "text-danger")}>
            {d.reason}
          </p>
        )}
      </div>
      <DeliveryBadge state={d.state} />
    </li>
  );
}

function ForwardRow({ leg, chain, onAction }: { leg: TraceLeg; chain: ActivityTrace["batch"]["chain"]; onAction: OnAction | undefined }) {
  const t = useT();
  const d = leg.delivery;
  const fwd = d.execution;
  const out = fwd?.amountIn ?? leg.execution.actualOut ?? leg.execution.expectedOut;
  return (
    <li className="flex items-start gap-2 py-2 first:pt-1">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium">
          {out ? <TokenAmount chain={chain} asset={leg.execution.assetOut} amount={out} /> : <AssetSymbol chain={chain} asset={leg.execution.assetOut} />}
          <ArrowRightIcon className="size-3 text-muted-foreground" aria-label={t("activity.arrowTo")} />
          {d.label ? (
            <span>{d.label}</span>
          ) : d.address ? (
            <Address value={d.address} chain={chain} kind="address" head={6} tail={4} className="font-normal" />
          ) : (
            <span>{t("activity.trace.delivery.unnamed")}</span>
          )}
        </div>
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
          {d.label && d.address && <Address value={d.address} chain={chain} kind="address" head={6} tail={4} />}
          {fwd?.txHash && <Address value={fwd.txHash} chain={chain} kind="tx" head={6} tail={4} />}
        </p>
        {d.reason && <p className={cn("line-clamp-3 text-xs break-words", d.state === "failed" ? "text-danger" : "text-muted-foreground")}>{d.reason}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <DeliveryBadge state={d.state} />
        {onAction && fwd && <ExecutionActions execution={fwd} onAction={onAction} />}
      </div>
    </li>
  );
}

/** Tokens that stay on the strategy wallet: one line for all of them, not one per token. */
function KeptRow({ legs, chain, state }: { legs: TraceLeg[]; chain: ActivityTrace["batch"]["chain"]; state: "kept" | "waiting" }) {
  const t = useT();
  const d = legs[0]!.delivery;
  const tokens = [...new Set(legs.map((l) => l.execution.assetOut).filter((a): a is string => a !== null))];
  return (
    <li className="flex items-start gap-2 py-2 first:pt-1">
      <TokenStack chain={chain} tokens={tokens} max={4} size="sm" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium">{d.label ? t("activity.trace.delivery.keptOn", { wallet: d.label }) : t("activity.trace.delivery.keptHere")}</p>
        {d.address && (
          <p className="flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground">
            <Address value={d.address} chain={chain} kind="address" head={6} tail={4} />
          </p>
        )}
      </div>
      <DeliveryBadge state={state} />
    </li>
  );
}
