import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowDownToLineIcon, ArrowUpRightIcon, FuelIcon, Undo2Icon, WalletIcon } from "lucide-react";
import {
  batchHealth,
  CASH,
  errorCodeOf,
  NATIVE,
  type ActivityTrace,
  type BatchHealth,
  type ChainKey,
  type Execution,
  type TraceDelivery,
  type TraceLeg,
  type TraceSource,
} from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { AssetSymbol, TokenAmount } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { dexName } from "@/lib/chains";
import { formatPct, formatPriceUsd, formatUsd } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/features/help/error-notice";
import { BatchTimingDetails } from "./batch-timing";
import type { Lookups, Party } from "./activity-model";
import { availableActions, ExecutionActions, type RowAction } from "./execution-actions";
import { ExecutionSwap } from "./execution-swap";
import { executionLook, PartyMark, PartyName, StatusTag } from "./feed-parts";
import { groupSources, type SourceLine } from "./source-groups";

type Tone = "success" | "warning" | "danger" | "info" | "neutral";
type OnAction = (ex: Execution, action: RowAction) => void;

const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", info: "bg-info", neutral: "bg-muted-foreground/40" };
const HEALTH_TONE: Record<BatchHealth, Tone> = { completed: "success", in_progress: "info", partial: "warning", failed: "danger", stopped: "neutral" };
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

/**
 * The path of one batch, top to bottom: what funded it, what it set out to buy, what it bought, where it went. Names, amounts
 * and reasons only: transaction hashes and addresses live in the technical part of the details.
 */
export function TraceSteps({ trace, lookups, onAction }: { trace: ActivityTrace; lookups: Lookups; onAction: OnAction | undefined }) {
  const t = useT();
  const { batch, sources, legs } = trace;
  const buys = legs.filter((l) => l.execution.kind === "auto_buy");
  const gas = legs.filter((l) => l.execution.kind === "gas_topup");
  const deliveries = buys.map((l) => l.delivery).filter((d) => d.mode !== "none");

  return (
    <ol className="flex flex-col">
      <Step title={t("activity.trace.funded")} tone="neutral">
        {sources.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">{t("activity.trace.src.none")}</p>
        ) : (
          <ul className="flex flex-col">
            {groupSources(sources).map((line) =>
              line.kind === "one" ? (
                <SourceRow key={line.source.id} source={line.source} chain={batch.chain} lookups={lookups} />
              ) : (
                <ReturnedGroup key={`returned:${line.asset}`} line={line} chain={batch.chain} lookups={lookups} />
              ),
            )}
          </ul>
        )}
      </Step>

      <Step title={t("activity.trace.batch")} tone="neutral">
        <BatchInfo trace={trace} />
      </Step>

      <Step
        title={t("activity.trace.buysTitle")}
        tone={buys.length + gas.length === 0 ? "neutral" : HEALTH_TONE[batchHealth([...gas, ...buys].map((l) => l.execution))]}
        last={deliveries.length === 0}
      >
        {buys.length + gas.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">{t("activity.trace.noBuys")}</p>
        ) : (
          <>
            <ul className="flex flex-col">
              {[...gas, ...buys].map((l) => (
                <LegRow key={l.execution.id} leg={l} onAction={onAction} />
              ))}
            </ul>
            {trace.timing && <BatchTimingDetails timing={trace.timing} />}
          </>
        )}
      </Step>

      {deliveries.length > 0 && (
        <Step title={t("activity.trace.deliveryTitle")} tone={deliveryTone(deliveries)} last>
          <Delivery legs={buys} chain={batch.chain} lookups={lookups} onAction={onAction} />
        </Step>
      )}
    </ol>
  );
}

/** A transaction that will not be tried again as it is: its error describes an attempt that is over. */
export const ended = (status: Execution["status"]) => status === "failed" || status === "skipped" || status === "cancelled";

/** A batch's failed or waiting legs as error occurrences: code, time, original text (the batch's row already names its chain). */
export function legOccurrences(legs: readonly TraceLeg[]) {
  return legs
    .map((l) => l.execution)
    .filter((ex) => ex.error && ex.status !== "confirmed" && ex.status !== "cancelled")
    .map((ex) => ({
      code: ex.dvfCode !== undefined ? ex.dvfCode : errorCodeOf(ex.error, ex.errorCode),
      at: ex.updatedAt,
      detail: ex.error,
      over: ended(ex.status),
    }));
}

function Step({ title, tone, last = false, children }: { title: string; tone: Tone; last?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex w-2.5 shrink-0 flex-col items-center" aria-hidden="true">
        <span className={cn("mt-1 size-2.5 rounded-full", DOT[tone])} />
        {!last && <span className="mt-1 w-px flex-1 bg-foreground/15" />}
      </span>
      <div className={cn("min-w-0 flex-1", !last && "pb-5")}>
        <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
        {children}
      </div>
    </li>
  );
}

/** A step's line: words on the left, figures on the right, an optional control at the end. */
function StepLine({
  main,
  sub,
  figure,
  end,
  reserveAction = false,
}: {
  main: ReactNode;
  sub?: ReactNode;
  figure?: ReactNode;
  end?: ReactNode;
  reserveAction?: boolean;
}) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">{main}</div>
        {sub && <div className="text-xs break-words text-muted-foreground">{sub}</div>}
      </div>
      {figure && <span className="flex shrink-0 items-center text-right text-sm tabular-nums">{figure}</span>}
      {reserveAction ? <span className="flex w-control-dense shrink-0 justify-center">{end}</span> : end}
    </li>
  );
}

// ---------------------------------------------------------------- funded by

const SOURCE_ICON = { deposit: ArrowDownToLineIcon, wallet: WalletIcon, returned: Undo2Icon } as const;

/** Several returns of one asset as one line ("Returned from 12 held-back buys, 12 × $0.19"), each one listed when opened. */
function ReturnedGroup({ line, chain, lookups }: { line: Extract<SourceLine, { kind: "returned" }>; chain: ChainKey; lookups: Lookups }) {
  const t = useT();
  const rich = useRich();
  const Icon = SOURCE_ICON.returned;
  return (
    <li className="py-1.5">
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
        <ul className="mt-1 flex flex-col pl-5.5">
          {line.items.map((s) => (
            <SourceRow key={s.id} source={s} chain={chain} lookups={lookups} />
          ))}
        </ul>
      </details>
    </li>
  );
}

function SourceRow({ source: s, chain, lookups }: { source: TraceSource; chain: ChainKey; lookups: Lookups }) {
  const t = useT();
  const rich = useRich();
  const Icon = SOURCE_ICON[s.kind];
  const d = s.deposit;
  // The strategy takes a share of a deposit: say which share when it is not all of it.
  const pct = d && BigInt(d.amount) > 0n ? Number((BigInt(s.amount) * 10_000n) / BigInt(d.amount)) / 100 : 100;
  const sub: ReactNode[] = [];
  if (d?.fromAddress)
    sub.push(
      <span key="from" className="inline-flex min-w-0 items-center gap-1">
        {t("activity.row.from")} <PartyName party={lookups.party(d.chain, d.fromAddress)} />
      </span>,
    );
  if (d && pct < 99.99)
    sub.push(
      <span key="part">
        {rich("activity.trace.src.partOf", {
          pct: formatPct(pct, { digits: Number.isInteger(pct) ? 0 : 1 }),
          amount: <TokenAmount chain={chain} asset={d.asset} amount={d.amount} icon={false} />,
        })}
      </span>,
    );
  if (d?.simulated) sub.push(<span key="test">{t("activity.trace.src.test")}</span>);
  if (s.kind === "returned")
    sub.push(
      <span key="why">{s.reason ? t("activity.trace.src.returnedWhy", { reason: serverText(s.reason) }) : t("activity.trace.src.returnedNoReason")}</span>,
    );
  return (
    <StepLine
      main={
        <>
          <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {s.moveId ? (
            <Link to={`/activity?open=${s.moveId}`} className="rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
              {t("activity.move.fromMove")}
            </Link>
          ) : (
            <span className="text-muted-foreground">{t(`activity.trace.src.${s.kind}`)}</span>
          )}
          <TokenAmount chain={chain} asset={s.asset} amount={s.amount} className="font-medium" />
        </>
      }
      sub={sub.length > 0 && <span className="inline-flex flex-wrap items-center gap-x-2">{sub}</span>}
      figure={s.usdValue !== null ? <span className="text-muted-foreground">{formatUsd(s.usdValue)}</span> : undefined}
    />
  );
}

// ---------------------------------------------------------------- batch

/** The plan in one glance: strategy and basket, the share of each token, and the few facts worth a line. */
function BatchInfo({ trace }: { trace: ActivityTrace }) {
  const t = useT();
  const { batch } = trace;
  const { plan } = batch;
  const facts = [
    trace.legs.some((l) => l.execution.kind === "gas_topup") ? t("activity.trace.plan.gas") : null,
    plan.cashKeptUsd > 0 ? t("activity.trace.plan.cash", { amount: formatUsd(plan.cashKeptUsd) }) : null,
    trace.fees
      ? t("activity.trace.plan.feePaid", { amount: formatUsd(trace.fees.paidUsd), pct: formatPct(trace.fees.pct, { digits: 1 }) })
      : plan.feeEstimateUsd !== null
        ? t("activity.trace.plan.fee", { amount: formatUsd(plan.feeEstimateUsd) })
        : null,
    batch.simulated ? t("activity.trace.plan.test") : null,
  ].filter((f): f is string => f !== null);
  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <p className="min-w-0 text-sm">
        <span className="font-medium">{batch.strategyName ?? t("live.deletedStrategy")}</span>
        {batch.basketName && <span className="text-muted-foreground">{` · ${batch.basketName}`}</span>}
      </p>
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
  const facts = [
    leg.priceUsd !== null ? t("activity.trace.leg.at", { price: formatPriceUsd(leg.priceUsd) }) : null,
    ex.dex ? dexName(ex.dex) : null,
    ex.feeUsd !== null ? t("activity.trace.leg.fee", { amount: formatUsd(ex.feeUsd) }) : null,
  ].filter((f): f is string => f !== null);
  return (
    <StepLine
      main={
        <>
          {gas && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <FuelIcon className="size-3.5" aria-hidden="true" />
              {t("status.kind.gas_topup")}
            </span>
          )}
          <ExecutionSwap execution={ex} />
          <StatusTag look={executionLook(ex.status)} />
        </>
      }
      sub={
        (facts.length > 0 || ex.approveFeeNative || ex.rentNative || ex.error) && (
          <span className="flex flex-col gap-0.5">
            {(facts.length > 0 || ex.approveFeeNative || ex.rentNative) && (
              <span className="flex flex-wrap gap-x-2.5 tabular-nums">
                {facts.map((f) => (
                  <span key={f}>{f}</span>
                ))}
                {ex.approveFeeNative && (
                  <span>
                    {rich("activity.trace.leg.approve", { amount: <TokenAmount chain={ex.chain} asset={NATIVE} amount={ex.approveFeeNative} icon={false} /> })}
                  </span>
                )}
                {ex.rentNative && (
                  <span title={t("activity.trace.direct.rentNote")}>
                    {rich("activity.trace.leg.rent", { amount: <TokenAmount chain={ex.chain} asset={NATIVE} amount={ex.rentNative} icon={false} /> })}
                  </span>
                )}
              </span>
            )}
            {ex.error && (
              <ErrorNotice
                code={ex.dvfCode !== undefined ? ex.dvfCode : errorCodeOf(ex.error, ex.errorCode)}
                details={[ex.error]}
                lastAt={ex.updatedAt}
                tone={ex.status === "failed" ? "auto" : "muted"}
                over={ended(ex.status)}
              />
            )}
          </span>
        )
      }
      figure={formatUsd(ex.usdValue)}
      end={onAction && <ExecutionActions execution={ex} onAction={onAction} />}
    />
  );
}

// ---------------------------------------------------------------- delivery

function DeliveryBadge({ state }: { state: TraceDelivery["state"] }) {
  const t = useT();
  return <Badge variant={DELIVERY_TONE[state]}>{t(`activity.trace.delivery.${state}`)}</Badge>;
}

function Delivery({ legs, chain, lookups, onAction }: { legs: TraceLeg[]; chain: ChainKey; lookups: Lookups; onAction: OnAction | undefined }) {
  const t = useT();
  const sent = legs.filter((l) => l.delivery.mode === "direct" || l.delivery.mode === "forward");
  const kept = legs.filter((l) => l.delivery.mode === "hold" && l.delivery.state === "kept");
  const waiting = legs.filter((l) => l.delivery.mode === "hold" && l.delivery.state === "waiting");
  const reserveAction =
    onAction !== undefined && sent.some(({ delivery }) => delivery.mode === "forward" && delivery.execution && availableActions(delivery.execution).length > 0);
  // One destination for every token (the usual case) is named once, above its lines.
  const addresses = new Set(sent.map((l) => l.delivery.address?.toLowerCase() ?? ""));
  const shared = sent.length > 0 && addresses.size === 1 ? destinationOf(sent[0]!.delivery, chain, lookups) : null;
  return (
    <ul className="flex flex-col">
      {shared && (
        <li className="flex items-center gap-2 py-1.5 text-sm">
          <span className="text-muted-foreground">{t("activity.details.to")}</span>
          <PartyMark party={shared} fallback={ArrowUpRightIcon} size="md" />
          <PartyName party={shared} className="font-medium" />
        </li>
      )}
      {sent.map((l) => (
        <SentRow key={l.execution.id} leg={l} chain={chain} lookups={lookups} onAction={onAction} named={shared === null} reserveAction={reserveAction} />
      ))}
      {kept.length > 0 && <KeptRow legs={kept} chain={chain} state="kept" reserveAction={reserveAction} />}
      {waiting.length > 0 && <KeptRow legs={waiting} chain={chain} state="waiting" reserveAction={reserveAction} />}
    </ul>
  );
}

/** Where the destination's name comes from: the address book now, else the label the server recorded, else the address. */
function destinationOf(d: TraceDelivery, chain: ChainKey, lookups: Lookups): Party | null {
  if (!d.address) return null;
  const party = lookups.party(chain, d.address);
  return party.kind === "unknown" && d.label ? { kind: "destination", label: d.label, icon: null, address: d.address } : party;
}

/**
 * A bought token on its way to a destination: paid by the swap itself (one transaction, says whether the amount was measured)
 * or sent on afterwards (a transfer that can be retried).
 */
function SentRow({
  leg,
  chain,
  lookups,
  onAction,
  named,
  reserveAction,
}: {
  leg: TraceLeg;
  chain: ChainKey;
  lookups: Lookups;
  onAction: OnAction | undefined;
  /** Name the destination on the line itself (when the batch's tokens went to more than one). */
  named: boolean;
  reserveAction: boolean;
}) {
  const t = useT();
  const rich = useRich();
  const d = leg.delivery;
  const ex = leg.execution;
  const direct = d.mode === "direct";
  const fwd = d.execution;
  const out = direct ? (ex.actualOut ?? ex.expectedOut) : (fwd?.amountIn ?? ex.actualOut ?? ex.expectedOut);
  const party = destinationOf(d, chain, lookups);
  const sub: ReactNode[] = [];
  if (direct) {
    if (d.state === "delivered" && out && ex.assetOut && d.measured === false)
      sub.push(
        <span key="min">{rich("activity.trace.direct.minimum", { amount: <TokenAmount chain={chain} asset={ex.assetOut} amount={out} icon={false} /> })}</span>,
      );
  }
  if (d.reason)
    sub.push(
      <span key="why" className={cn(!(d.state === "cancelled" || d.state === "waiting") && "text-danger")}>
        {serverText(d.reason)}
      </span>,
    );
  if (fwd?.note) sub.push(<span key="note">{serverText(fwd.note)}</span>);
  return (
    <StepLine
      main={
        <>
          {out ? <TokenAmount chain={chain} asset={ex.assetOut} amount={out} className="font-medium" /> : <AssetSymbol chain={chain} asset={ex.assetOut} />}
          {named && (
            <>
              <ArrowUpRightIcon className="size-3.5 text-muted-foreground" aria-label={t("activity.arrowTo")} />
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <PartyMark party={party} fallback={ArrowUpRightIcon} size="md" />
                {party ? <PartyName party={party} /> : <span>{t("activity.trace.delivery.unnamed")}</span>}
              </span>
            </>
          )}
        </>
      }
      sub={sub.length > 0 && <span className="flex flex-col gap-0.5">{sub}</span>}
      figure={<DeliveryBadge state={d.state} />}
      end={onAction && !direct && fwd && <ExecutionActions execution={fwd} onAction={onAction} />}
      reserveAction={reserveAction}
    />
  );
}

/** Tokens that stay on the strategy wallet: one line for all of them, not one per token. */
function KeptRow({ legs, chain, state, reserveAction }: { legs: TraceLeg[]; chain: ChainKey; state: "kept" | "waiting"; reserveAction: boolean }) {
  const t = useT();
  const d = legs[0]!.delivery;
  const tokens = [...new Set(legs.map((l) => l.execution.assetOut).filter((a): a is string => a !== null))];
  return (
    <StepLine
      main={
        <>
          <TokenStack chain={chain} tokens={tokens} max={4} size="sm" />
          <span>{d.label ? t("activity.trace.delivery.keptOn", { wallet: d.label }) : t("activity.trace.delivery.keptHere")}</span>
        </>
      }
      figure={<DeliveryBadge state={state} />}
      reserveAction={reserveAction}
    />
  );
}
