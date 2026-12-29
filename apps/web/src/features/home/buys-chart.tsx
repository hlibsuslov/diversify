import { useMemo } from "react";
import { Bar, BarChart, XAxis, YAxis } from "recharts";
import { ChartColumnIcon } from "lucide-react";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useAnalyticsDaily } from "@/hooks/use-analytics";
import { formatDay, formatDecimal, formatInt } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { daysWithBuys, periodDays } from "./home-stats-model";
import { Widget, WidgetEmpty } from "./widget-parts";

/** Buys per day for the last 30 days, from the same answer the status numbers use. */
export default function BuysChart() {
  const t = useT();
  const analytics = useAnalyticsDaily();
  const days = analytics.data?.days;
  const daily = useMemo(() => days && daysWithBuys(days, periodDays(days, "30", Date.now())), [days]);
  const total = useMemo(() => (daily ?? []).reduce((n, d) => n + d.buys, 0), [daily]);
  const config = { buys: { label: t("home.chart.buys"), color: "var(--chart-1)" } } satisfies ChartConfig;
  const title = t("home.widget.buysChart.name");

  return (
    <Widget id="home-w-buysChart" title={title}>
      {analytics.isPending ? (
        <Skeleton className="h-64 rounded-3xl" role="status" aria-label={t("home.chart.loading")} />
      ) : analytics.isError ? (
        <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} className="rounded-3xl" />
      ) : total === 0 || !daily ? (
        <WidgetEmpty icon={ChartColumnIcon} title={t("home.chart.empty")} description={t("home.chart.emptyDesc")} />
      ) : (
        <div className="flex flex-col gap-4 px-4 pt-2 pb-1 @md:px-5">
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{formatInt(total)}</span>
            <span className="text-sm text-muted-foreground">{t.plural("home.chart.caption", total)}</span>
            <span className="text-sm text-muted-foreground @xl:ml-auto">{t("home.chart.perDay", { n: formatDecimal(total / daily.length, 1) })}</span>
          </p>
          <ChartContainer config={config} className="aspect-auto h-36 w-full @xl:h-44" role="img" aria-label={t("home.chart.label", { total })}>
            <BarChart data={daily} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
              <YAxis width={28} allowDecimals={false} tickLine={false} axisLine={false} tickCount={4} />
              <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={36} tickFormatter={formatDay} />
              <ChartTooltip
                cursor={{ fill: "var(--muted)" }}
                content={<ChartTooltipContent labelFormatter={(_, p) => formatDay(String(p[0]?.payload?.day ?? ""))} />}
              />
              <Bar dataKey="buys" fill="var(--color-buys)" fillOpacity={0.75} activeBar={{ fillOpacity: 1 }} radius={[3, 3, 0, 0]} maxBarSize={18} />
            </BarChart>
          </ChartContainer>
        </div>
      )}
    </Widget>
  );
}
