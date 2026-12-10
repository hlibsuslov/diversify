import { useEffect } from "react";
import { RefreshCwIcon } from "lucide-react";
import type { Strategy } from "@accrue/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/common/hint";
import { ErrorState } from "@/components/common/states";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { WeightCompare } from "@/components/common/weight-compare";
import { useStrategyPreview } from "@/hooks/use-strategies";
import { dexName } from "@/lib/chains";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import type { BatchPreview } from "@/lib/types";

type Leg = BatchPreview["legs"][number];

function LegRow({ leg, chain }: { leg: Leg; chain: Strategy["chain"] }) {
  const t = useT();
  const rich = useRich();
  const q = leg.quote;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-2 font-semibold">
          <TokenIcon chain={chain} asset={leg.assetOut} symbol={leg.symbolOut} size="sm" />
          {leg.symbolOut ?? <span className="font-mono text-xs">{shortMiddle(leg.assetOut)}</span>}
        </span>
        <span className="text-sm tabular-nums">{formatUsd(leg.usdValue)}</span>
      </div>
      <div className="flex flex-col gap-1">
        <WeightCompare targetBps={leg.targetWeightBps} currentBps={leg.currentWeightBps} />
        <p className="text-xs text-muted-foreground tabular-nums">
          {t("strategies.preview.holding", { current: leg.currentWeightBps === null ? "—" : formatPct(leg.currentWeightBps / 100, { digits: 1 }), target: formatPct(leg.targetWeightBps / 100, { digits: 1 }) })}
        </p>
      </div>
      {leg.error ? (
        <p className="text-sm text-danger">{leg.error}</p>
      ) : q ? (
        <div className="flex flex-col gap-1 text-sm">
          <p>
            {rich("strategies.preview.expect", { amount: <TokenAmount chain={chain} asset={leg.assetOut} amount={q.expectedOut} className="font-medium" />, dex: dexName(q.dex) })}
            {q.priceImpactBps !== null && t("strategies.preview.impact", { pct: formatPct(q.priceImpactBps / 100) })}
          </p>
          {q.warnings.map((w) => (
            <p key={w} className="text-xs text-warning">
              {w}
            </p>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("strategies.preview.noQuote")}</p>
      )}
    </li>
  );
}

/** What the next batch would buy right now: legs, weights and live quotes. */
export function StrategyPreview({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const rich = useRich();
  const preview = useStrategyPreview();
  const { mutate } = preview;
  useEffect(() => mutate(strategy.id), [mutate, strategy.id]);

  const data = preview.data;
  const feePct = data && data.feeEstimateUsd !== null && data.totalUsd ? (data.feeEstimateUsd / data.totalUsd) * 100 : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {rich("strategies.preview.intro", { batch: <Hint term="batch">{t("strategies.preview.introTerm")}</Hint> })}
        </p>
        <Button variant="outline" size="sm" onClick={() => mutate(strategy.id)} disabled={preview.isPending}>
          {preview.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          {t("strategies.preview.refresh")}
        </Button>
      </div>
      {preview.isPending && !data ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("strategies.preview.asking")}>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : preview.isError ? (
        <ErrorState error={preview.error} onRetry={() => mutate(strategy.id)} title={t("strategies.preview.buildError")} />
      ) : data ? (
        <>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border">
            <div className="flex flex-col gap-0.5 bg-card p-3">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.size")}</dt>
              <dd className="text-lg font-semibold tabular-nums">{formatUsd(data.totalUsd)}</dd>
            </div>
            <div className="flex flex-col gap-0.5 bg-card p-3">
              <dt className="text-xs text-muted-foreground">{t("strategies.preview.fee")}</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {formatUsd(data.feeEstimateUsd)}
                {feePct !== null && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{t("strategies.preview.feeShare", { pct: formatPct(feePct, { digits: 1 }) })}</span>}
              </dd>
            </div>
          </dl>
          {feePct !== null && feePct > strategy.maxFeePct && (
            <Alert variant="warning">
              <AlertDescription>
                {t("strategies.preview.feeAbove", { pct: formatPct(strategy.maxFeePct, { digits: 1 }) })}
              </AlertDescription>
            </Alert>
          )}
          {data.legs.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("strategies.preview.nothing")}</p>

          ) : (
            <ul className="flex flex-col gap-2">
              {data.legs.map((leg) => (
                <LegRow key={leg.assetOut} leg={leg} chain={strategy.chain} />
              ))}
            </ul>
          )}
        </>
      ) : null}
    </div>
  );
}
