import { useState } from "react";
import type { Strategy } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { ErrorState } from "@/components/common/states";
import { Stat, StatGrid } from "@/components/common/stat";
import { FeesChart, VolumeChart } from "@/features/analytics/analytics-charts";
import { useAnalytics, type AnalyticsRange } from "@/hooks/use-analytics";
import { formatPct, formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { HoldingsTable } from "./holdings-table";
import { SegmentItem } from "./strategy-ui";

const RANGES: { value: AnalyticsRange; label: MessageKey }[] = [
  { value: "7d", label: "strategies.performance.range7d" },
  { value: "30d", label: "strategies.performance.range30d" },
  { value: "90d", label: "strategies.performance.range90d" },
  { value: "all", label: "strategies.performance.rangeAll" },
];

/** What this strategy holds against its targets and its next buy (all time), then its results for a period and the daily charts. */
export function StrategyPerformance({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const q = useAnalytics(range, true);
  const row = q.data?.strategies.find((s) => s.strategyId === strategy.id);
  const pnl = row?.pnlUsd ?? null;
  const held = (row?.holdings ?? []).filter((h) => h.priceBasis !== undefined && h.priceBasis !== "market" && h.acquired !== "0");
  const names = (of: (basis: string | null) => boolean) =>
    held
      .filter((h) => of(h.priceBasis ?? null))
      .map((h) => h.symbol ?? "?")
      .join(", ");
  const [unpriced, last, indirect] = [names((b) => b === null), names((b) => b === "last"), names((b) => b !== null && b !== "last")];
  const notes = [
    ...(unpriced ? [t("prices.unpriced", { assets: unpriced })] : []),
    ...(last ? [t("portfolio.stale", { assets: last })] : []),
    ...(indirect ? [t("portfolio.indirect", { assets: indirect })] : []),
  ];

  return (
    <div className="flex flex-col gap-5">
      <section aria-labelledby="holdings-heading" className="flex flex-col gap-3">
        <h3 id="holdings-heading" className="text-sm font-semibold">
          {t("strategies.performance.holdings")}
        </h3>
        <HoldingsTable strategy={strategy} />
      </section>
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
        <div className="flex flex-col gap-2">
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
          {notes.map((n) => (
            <p key={n} className="text-xs text-muted-foreground">
              {n}
            </p>
          ))}
        </div>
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
