import { useState } from "react";
import type { Strategy } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { ErrorState } from "@/components/common/states";
import { Stat, StatGrid } from "@/components/common/stat";
import { FeesChart, VolumeChart } from "@/features/analytics/analytics-charts";
import { HoldingsList } from "@/features/analytics/holdings-list";
import { useAnalytics, type AnalyticsRange } from "@/hooks/use-analytics";
import { formatPct, formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { SegmentItem } from "./strategy-ui";

const RANGES: { value: AnalyticsRange; label: MessageKey }[] = [
  { value: "7d", label: "strategies.performance.range7d" },
  { value: "30d", label: "strategies.performance.range30d" },
  { value: "90d", label: "strategies.performance.range90d" },
  { value: "all", label: "strategies.performance.rangeAll" },
];

/** Results of this strategy: totals, what it holds against its targets, and the daily charts. */
export function StrategyPerformance({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const q = useAnalytics(range, true);
  const row = q.data?.strategies.find((s) => s.strategyId === strategy.id);
  const pnl = row?.pnlUsd ?? null;

  return (
    <div className="flex flex-col gap-5">
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={range}
        onValueChange={(v) => v && setRange(v as AnalyticsRange)}
        aria-label={t("strategies.performance.rangeLabel")}
        className="self-start"
      >
        {RANGES.map((r) => (
          <SegmentItem key={r.value} value={r.value} className="px-3">
            {t(r.label)}
          </SegmentItem>
        ))}
      </ToggleGroup>
      {q.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("strategies.performance.loading")}>
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !row ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("strategies.performance.none")}</p>
      ) : (
        <>
          <StatGrid className="sm:grid-cols-4">
            <Stat label={t("strategies.performance.invested")} value={formatUsd(row.investedUsd)} />
            <Stat label={t("strategies.performance.value")} value={formatUsd(row.currentValueUsd)} />
            <Stat
              label={t("strategies.performance.profit")}
              value={pnl === null ? "—" : `${pnl > 0 ? "+" : pnl < 0 ? "−" : ""}${formatUsd(Math.abs(pnl))}`}
              tone={pnl === null || pnl === 0 ? "default" : pnl > 0 ? "success" : "danger"}
              hint={row.pnlPct === null ? undefined : formatPct(row.pnlPct, { sign: true })}
            />
            <Stat label={t("strategies.performance.fees")} value={formatUsd(row.feesUsd)} hint={t.plural("strategies.performance.batches", row.buys)} />
          </StatGrid>
          <section aria-labelledby="holdings-heading" className="flex flex-col gap-3">
            <h3 id="holdings-heading" className="text-sm font-semibold">
              {t("strategies.performance.holdings")}
            </h3>
            <HoldingsList row={row} />
          </section>
        </>
      )}
      {q.data && q.data.daily.some((d) => d.volumeUsd > 0 || d.feesUsd > 0) && (
        <section aria-labelledby="daily-heading" className="flex flex-col gap-3">
          <h3 id="daily-heading" className="text-sm font-semibold">
            {t("strategies.performance.daily")} <span className="font-normal text-muted-foreground">{t("strategies.performance.allStrategies")}</span>
          </h3>
          <VolumeChart data={q.data.daily} />
          <FeesChart data={q.data.daily} />
        </section>
      )}
    </div>
  );
}
