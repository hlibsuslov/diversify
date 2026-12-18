import { useEffect, type ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { CHAINS, type Strategy } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ChainIcon } from "@/components/common/chain-icon";
import { ErrorState } from "@/components/common/states";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { WeightCompare } from "@/components/common/weight-compare";
import { chainShortName } from "@/features/wallets/chain-names";
import { useStrategyPreview } from "@/hooks/use-strategies";
import { dexName } from "@/lib/chains";
import { formatDateTime, formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { BatchPreview } from "@/lib/types";
import { cn } from "@/lib/utils";
import { owedStatus, previewSections, type PlanData, type PreviewSection } from "./lane-model";

type Leg = BatchPreview["legs"][number];
type Delivery = NonNullable<BatchPreview["delivery"]>;

function LegRow({ leg, chain, policy }: { leg: Leg; chain: Strategy["chain"]; policy: Delivery["policy"] | undefined }) {
  const t = useT();
  const q = leg.quote;
  const assetName = leg.symbolOut ?? shortMiddle(leg.assetOut);
  return (
    <li className="flex min-w-0 flex-col gap-3 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h5 className="flex min-w-0 items-center gap-2 font-semibold wrap-anywhere">
          <TokenIcon chain={chain} asset={leg.assetOut} symbol={leg.symbolOut} size="sm" />
          {leg.symbolOut ?? <span className="font-mono text-xs">{assetName}</span>}
        </h5>
        <span className="font-medium tabular-nums">{formatUsd(leg.usdValue)}</span>
      </div>
      {leg.error ? (
        <p className="text-sm wrap-anywhere text-danger">{leg.error}</p>
      ) : q ? (
        <div className="flex min-w-0 flex-col gap-2">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.estimate")}</dt>
              <dd className="font-medium">
                <TokenAmount chain={chain} asset={leg.assetOut} amount={q.expectedOut} icon={false} className="flex-wrap wrap-anywhere" />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.minimum")}</dt>
              <dd>
                <TokenAmount chain={chain} asset={leg.assetOut} amount={q.minOut} icon={false} className="flex-wrap wrap-anywhere" />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.venue")}</dt>
              <dd className="wrap-anywhere">{dexName(q.dex)}</dd>
            </div>
            {q.priceImpactBps !== null && (
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("strategies.preview.priceImpact")}</dt>
                <dd className="tabular-nums">{formatPct(q.priceImpactBps / 100)}</dd>
              </div>
            )}
          </dl>
          {q.warnings.map((w) => (
            <p key={w} className="text-xs wrap-anywhere text-warning">
              {w}
            </p>
          ))}
          {leg.directBlocked && (
            <p className="text-xs wrap-anywhere text-warning">
              {t(policy === "direct_or_forward" ? "strategies.preview.sendOn" : "strategies.preview.waiting", { reason: leg.directBlocked })}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("strategies.preview.noQuote")}</p>
      )}
      {/* The executor's own checks on this quote: a leg it would hold back says so, with the reason. */}
      {leg.check && !leg.check.ok && !leg.error && (
        <p className="text-xs wrap-anywhere text-warning">{t("strategies.preview.heldBack", { reason: leg.check.reason ?? leg.check.code ?? "" })}</p>
      )}
      <ExpandableDetails
        summary={
          <>
            {t("strategies.preview.allocation")}
            <span className="sr-only"> · {assetName}</span>
          </>
        }
        summaryClassName="w-fit text-xs"
      >
        <WeightCompare targetBps={leg.targetWeightBps} currentBps={leg.currentWeightBps} />
        <p className="mt-2 text-xs text-muted-foreground tabular-nums">
          {t("strategies.preview.holding", {
            current: leg.currentWeightBps === null ? "—" : formatPct(leg.currentWeightBps / 100, { digits: 1 }),
            target: formatPct(leg.targetWeightBps / 100, { digits: 1 }),
          })}
        </p>
      </ExpandableDetails>
    </li>
  );
}

/** Where the batch's output goes and what the whole operation costs in transactions and fees. */
function DeliveryBlock({ delivery: d }: { delivery: Delivery }) {
  const t = useT();
  return (
    <section aria-label={t("strategies.preview.delivery.title")} className="flex min-w-0 flex-col gap-3">
      <h4 className="text-base font-semibold">{t("strategies.preview.delivery.title")}</h4>
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-3 text-sm">
        <div className="col-span-2 min-w-0">
          <dt className="text-xs text-muted-foreground">{t("strategies.preview.delivery.network")}</dt>
          <dd className="font-medium">{CHAINS[d.chain].name}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("strategies.preview.delivery.source")}</dt>
          <dd data-private className="font-mono text-xs wrap-anywhere">
            {shortMiddle(d.source, 6, 5)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("strategies.preview.delivery.recipient")}</dt>
          <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 wrap-anywhere">
            {d.plan !== "none" && d.recipient ? (
              <>
                {d.recipientLabel && <span>{d.recipientLabel}</span>}
                <span data-private className="font-mono text-xs text-muted-foreground">
                  {shortMiddle(d.recipient, 6, 5)}
                </span>
              </>
            ) : (
              t("strategies.preview.delivery.stays")
            )}
          </dd>
        </div>
      </dl>
      {d.plan !== "none" && <p className="text-sm text-muted-foreground">{t(`strategies.preview.delivery.plan.${d.plan}`)}</p>}
      <ExpandableDetails summary={t("strategies.preview.delivery.costDetails")} className="border-t border-border/70 pt-3">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t("strategies.preview.delivery.swapFee")}</dt>
          <dd className="text-right tabular-nums">{formatUsd(d.swapFeeUsd)}</dd>
          {d.recipient && d.forwardFeeUsd !== null && d.plan === "forward" && (
            <>
              <dt className="text-muted-foreground">{t("strategies.preview.delivery.forwardFee")}</dt>
              <dd className="text-right tabular-nums">{formatUsd(d.forwardFeeUsd)}</dd>
            </>
          )}
        </dl>
        {d.recipient && d.plan !== "none" && <p className="mt-2 text-xs text-muted-foreground">{t("strategies.preview.delivery.forwardFeeNote")}</p>}
        {d.setupTransactions ? <p className="mt-2 text-xs text-muted-foreground">{t("strategies.preview.delivery.setupNote")}</p> : null}
      </ExpandableDetails>
    </section>
  );
}

/**
 * One chain's plan: the batch's status, size, fee, buys and delivery. A strategy on one chain is one of these; a strategy with
 * lanes is one per lane (`compact`: a lane with nothing to buy shows no size, fee or delivery).
 */
function PlanView({ strategy, chain, plan, compact = false }: { strategy: Strategy; chain: Strategy["chain"]; plan: PlanData; compact?: boolean }) {
  const t = useT();
  const feePct = plan.feeEstimateUsd !== null && plan.totalUsd ? (plan.feeEstimateUsd / plan.totalUsd) * 100 : null;
  // A batch-wide estimate can be compared to a shared limit, or to the limit for its only buy.
  const compareFee = plan.legs.length === 1 || (strategy.feePolicy && strategy.feePolicy !== "individual");
  const aboveLimit = compareFee && plan.status !== "ready" && feePct !== null && feePct > strategy.maxFeePct;
  const marketClosed = plan.blockingReasons?.includes("MARKET_CLOSED");
  const nothing = compact && plan.legs.length === 0;
  return (
    <>
      <div className="empty:hidden">
        {aboveLimit && (
          <Alert variant="warning">
            <AlertTitle>{t("strategies.preview.feeLimitTitle")}</AlertTitle>
            <AlertDescription>{t("strategies.preview.feeAbove", { pct: formatPct(strategy.maxFeePct, { digits: 1 }) })}</AlertDescription>
          </Alert>
        )}
        {plan.status === "waiting" && (
          <Alert variant="info">
            <AlertTitle>{t("financialStatus.waiting")}</AlertTitle>
            <AlertDescription>
              {marketClosed
                ? t("strategies.preview.waitMarket", { when: plan.nextCheckAt ? formatDateTime(plan.nextCheckAt) : "—" })
                : t("strategies.preview.notYetCalm")}
              {plan.waitingReason && !marketClosed && (
                <ExpandableDetails summary={t("wallets.transfer.technicalDetails")} className="mt-1.5" summaryClassName="text-xs">
                  <span className="block font-mono text-xs wrap-anywhere text-muted-foreground">{plan.waitingReason}</span>
                </ExpandableDetails>
              )}
            </AlertDescription>
          </Alert>
        )}
        {plan.status === "ready" && (
          <Alert variant="success">
            <AlertTitle>{t("strategies.preview.ready")}</AlertTitle>
          </Alert>
        )}
      </div>

      {!nothing && (
        <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3 border-y border-border/70 py-3.5 @min-[36rem]/preview:grid-cols-3">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{t("strategies.preview.size")}</dt>
            <dd className="text-2xl leading-tight font-semibold wrap-anywhere tabular-nums">{formatUsd(plan.totalUsd)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{t("strategies.preview.fee")}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-2xl leading-tight font-semibold wrap-anywhere tabular-nums">{formatUsd(plan.feeEstimateUsd)}</span>
              {feePct !== null && (
                <span className="text-xs text-muted-foreground">{t("strategies.preview.feeShare", { pct: formatPct(feePct, { digits: 1 }) })}</span>
              )}
            </dd>
          </div>
          {plan.delivery && (
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.delivery.transactions")}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-2xl leading-tight font-semibold tabular-nums">{plan.delivery.transactions}</span>
                <span className="text-xs text-muted-foreground">{t("strategies.preview.delivery.transactionsNote")}</span>
              </dd>
            </div>
          )}
        </dl>
      )}

      <div
        className={cn(
          "grid min-w-0 gap-4",
          plan.delivery && !nothing && "@min-[40rem]/preview:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @min-[40rem]/preview:gap-6",
        )}
      >
        <section aria-label={t("strategies.preview.buys")} className="min-w-0">
          <h4 className="text-base font-semibold">{t("strategies.preview.buys")}</h4>
          {plan.legs.length === 0 ? (
            <p className="pt-2 text-sm text-muted-foreground">
              {t(plan.status === "empty" || plan.totalUsd === 0 ? "strategies.preview.nothing" : "strategies.preview.noPlan")}
            </p>
          ) : (
            <ul className="divide-y divide-border/70">
              {plan.legs.map((leg) => (
                <LegRow key={leg.assetOut} leg={leg} chain={chain} policy={plan.delivery?.policy} />
              ))}
            </ul>
          )}
        </section>
        {plan.delivery && !nothing && (
          <div className="min-w-0 border-t border-border/70 pt-4 @min-[40rem]/preview:border-s @min-[40rem]/preview:border-t-0 @min-[40rem]/preview:ps-6 @min-[40rem]/preview:pt-0">
            <DeliveryBlock delivery={plan.delivery} />
          </div>
        )}
      </div>
    </>
  );
}

/** Money that landed on another chain for this lane and has not moved yet, with what it waits for (the same lines as the pot by chain). */
function OwedNotes({ lane }: { lane: Pick<PreviewSection, "chain" | "owed"> }) {
  const t = useT();
  const name = chainShortName(lane.chain);
  if (lane.owed.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground tabular-nums">
      {lane.owed.map((wait) => {
        const status = owedStatus(wait);
        return (
          <li key={`${wait.from.chain}:${wait.from.coin}`}>
            <span className="text-foreground">{t("strategies.lanes.owed", { chain: name, usd: formatUsd(wait.usd) })}</span>
            {" · "}
            {status === "never"
              ? t("strategies.lanes.never")
              : status === "ready"
                ? t("strategies.lanes.ready")
                : t("strategies.lanes.waits", { min: formatUsd(wait.minTransferUsd) })}
            {lane.owed.length > 1 && <> · {t("strategies.lanes.from", { coin: wait.from.coin, chain: chainShortName(wait.from.chain) })}</>}
          </li>
        );
      })}
    </ul>
  );
}

/** A lane of a strategy with a basket on several chains: its chain, then its own plan. */
function LaneSection({ chain, children }: { chain: Strategy["chain"]; children: ReactNode }) {
  const t = useT();
  return (
    <section
      aria-label={t("strategies.preview.lane", { chain: chainShortName(chain) })}
      className="flex min-w-0 flex-col gap-4 border-t border-border/70 pt-4 first:border-t-0 first:pt-0"
    >
      <h4 className="inline-flex w-fit items-center gap-2 rounded-full border border-border/70 py-1 ps-2 pe-3 text-sm font-medium">
        <ChainIcon chain={chain} size={16} />
        {chainShortName(chain)}
      </h4>
      {children}
    </section>
  );
}

/** What the next batch would buy right now: legs, weights and live quotes; a strategy across chains shows each chain's lane. */
export function StrategyPreview({ strategy, dirty }: { strategy: Strategy; dirty: boolean }) {
  const t = useT();
  const preview = useStrategyPreview();
  const { mutate } = preview;
  useEffect(() => mutate(strategy.id), [mutate, strategy.id]);

  const data = preview.data;
  const sections = data ? previewSections(strategy, data) : [];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">{t("strategies.overview.previewTitle")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("strategies.preview.intro")}</p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => mutate(strategy.id)} disabled={preview.isPending}>
          {preview.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          {t("strategies.preview.refresh")}
        </Button>
      </div>
      {dirty && (
        <Alert variant="info">
          <AlertDescription>{t("strategies.dialog.unsaved")}</AlertDescription>
        </Alert>
      )}
      {(preview.isIdle || preview.isPending) && !data ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("strategies.preview.asking")}>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : preview.isError ? (
        <ErrorState error={preview.error} onRetry={() => mutate(strategy.id)} title={t("strategies.preview.buildError")} />
      ) : data ? (
        sections.length ? (
          sections.map((section) => (
            <LaneSection key={section.chain} chain={section.chain}>
              <OwedNotes lane={section} />
              <PlanView strategy={strategy} chain={section.chain} plan={section.plan} compact />
            </LaneSection>
          ))
        ) : (
          <PlanView strategy={strategy} chain={strategy.chain} plan={data} />
        )
      ) : null}
    </div>
  );
}
