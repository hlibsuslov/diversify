import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ChartNoAxesCombinedIcon } from "lucide-react";
import { BY_HAND, periodResult, type Portfolio, PortfolioMode, rollup } from "@diversify/shared";
import { Surface } from "@/components/common/section";
import { EmptyState, ErrorState } from "@/components/common/states";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { Button } from "@/components/ui/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { usePortfolio, type PortfolioScope } from "@/hooks/use-portfolio";
import { formatFeeUsd, formatInt, formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AssetTable } from "./asset-table";
import { Breakdown, Movers } from "./breakdown";
import { type ChartView, PortfolioChart } from "./portfolio-chart";
import { assetRows, inRange, type Range, RANGES, rangeDays, signedUsd, toneOf } from "./portfolio-model";

const ANY = "any";

function Figure({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-lg leading-tight font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground tabular-nums">{hint}</dd>}
    </div>
  );
}

/** The result so far in one line of figures, then how it came about. */
function Summary({ portfolio }: { portfolio: Portfolio }) {
  const t = useT();
  const [range, setRange] = useState<Range>("all");
  const [view, setView] = useState<ChartView>("value");
  const total = rollup(portfolio.positions);
  const days = rangeDays(range);
  // Over the whole life the headline above already says it.
  const period = days !== null && days < portfolio.series.length ? periodResult(portfolio.series, days) : null;
  const estimated = portfolio.assets.filter((a) => a.estimated).map((a) => a.symbol);
  const stale = portfolio.assets.filter((a) => a.stale).map((a) => a.symbol);
  const indirect = portfolio.assets.filter((a) => a.indirect).map((a) => a.symbol);
  const notes = [
    ...(indirect.length > 0 ? [t("portfolio.indirect", { assets: indirect.join(", ") })] : []),
    ...(stale.length > 0 ? [t("portfolio.stale", { assets: stale.join(", ") })] : []),
    ...(estimated.length > 0 ? [t("portfolio.estimated", { assets: estimated.join(", ") })] : []),
    ...(portfolio.skipped > 0 ? [t.plural("portfolio.skipped", portfolio.skipped)] : []),
  ];

  return (
    <Surface className="flex flex-col gap-6 p-5 md:p-7">
      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6 min-[112.5rem]:justify-start min-[112.5rem]:gap-x-24">
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">{t("portfolio.worthNow")}</p>
          <p className="text-4xl leading-none font-semibold tracking-tight tabular-nums md:text-5xl">{formatUsd(total.valueUsd)}</p>
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className={cn("text-base font-semibold tabular-nums", toneOf(total.pnlUsd))}>
              {signedUsd(total.pnlUsd)} ({formatPct(total.pnlPct, { sign: true })})
            </span>
            <span className="text-muted-foreground">{t("portfolio.sinceStart")}</span>
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-10 gap-y-5 sm:grid-cols-4">
          <Figure
            label={t("portfolio.putIn")}
            value={formatUsd(total.investedUsd)}
            hint={Math.abs(total.realizedUsd) >= 0.005 ? t("portfolio.realized", { amount: signedUsd(total.realizedUsd) }) : undefined}
          />
          <Figure
            label={t("portfolio.fees")}
            value={formatFeeUsd(total.feesUsd)}
            hint={total.boughtUsd > 0 ? t("portfolio.ofBought", { pct: formatPct((total.feesUsd / total.boughtUsd) * 100) }) : undefined}
          />
          <Figure label={t("portfolio.assetCount")} value={formatInt(total.assets)} />
          <Figure
            label={t("portfolio.buyCount")}
            value={formatInt(total.buys)}
            hint={total.buys > 0 ? t("portfolio.onAverage", { amount: formatUsd(total.boughtUsd / total.buys) }) : undefined}
          />
        </dl>
      </div>
      <div className="flex flex-col gap-4 border-t pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            size="sm"
            width="full"
            className="sm:w-fit"
            value={view}
            onValueChange={(v) => setView(v as ChartView)}
            aria-label={t("portfolio.viewLabel")}
          >
            <SegmentedControlItem value="value">{t("portfolio.worth")}</SegmentedControlItem>
            <SegmentedControlItem value="profit">{t("portfolio.profit")}</SegmentedControlItem>
          </SegmentedControl>
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground lg:ml-auto" aria-live="polite" data-slot="period">
            {period && (
              <>
                <span className={cn("font-medium tabular-nums", toneOf(period.gainUsd))}>
                  {signedUsd(period.gainUsd)} ({formatPct(period.gainPct, { sign: true, digits: 1 })})
                </span>
                <span className="tabular-nums">{t("portfolio.added", { amount: signedUsd(period.addedUsd) })}</span>
              </>
            )}
          </p>
          <SegmentedControl
            size="sm"
            width="full"
            className="sm:w-fit"
            value={range}
            onValueChange={(v) => setRange(v as Range)}
            aria-label={t("portfolio.rangeLabel")}
          >
            {RANGES.map((r) => (
              <SegmentedControlItem key={r} value={r}>
                {t(`portfolio.ranges.${r}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        <PortfolioChart points={inRange(portfolio.series, range)} view={view} label={t(view === "value" ? "portfolio.valueChart" : "portfolio.profitChart")} />
        {notes.length > 0 && <p className="text-xs text-muted-foreground">{notes.join(" ")}</p>}
      </div>
    </Surface>
  );
}

export default function PortfolioPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const mode = PortfolioMode.safeParse(params.get("mode"));
  const strategyId = params.get("strategy") ?? undefined;
  const scope: PortfolioScope = { ...(mode.success && { mode: mode.data }), ...(strategyId && { strategyId }) };
  const q = usePortfolio(scope);
  const data = q.data;
  const rows = useMemo(() => (data ? assetRows(data) : []), [data]);
  const setParam = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) value === null ? next.delete(key) : next.set(key, value);
        return next;
      },
      { replace: true },
    );

  if (q.isPending)
    return (
      <div className={PAGE.wide}>
        <PageTitle>{t("nav.portfolio")}</PageTitle>
        <div className="flex flex-col gap-6" role="status" aria-label={t("common.loading")}>
          <Skeleton className="h-[32rem] rounded-3xl" />
          <Skeleton className="h-64 rounded-3xl" />
        </div>
      </div>
    );
  if (q.isError)
    return (
      <div className={PAGE.wide}>
        <PageTitle>{t("nav.portfolio")}</PageTitle>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );

  const { buys, strategies } = q.data;
  const both = buys.live > 0 && buys.paper > 0;
  const nothing = buys.live + buys.paper === 0;
  const picked = strategyId ?? ANY;
  const known = picked === ANY || picked === BY_HAND || strategies.some((s) => s.id === picked);

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("nav.portfolio")}</PageTitle>
      {nothing ? (
        <EmptyState
          icon={ChartNoAxesCombinedIcon}
          title={t("portfolio.emptyTitle")}
          description={t("portfolio.emptyDesc")}
          action={
            <Button asChild>
              <Link to="/strategies">{t("nav.strategies")}</Link>
            </Button>
          }
        />
      ) : (
        <>
          <div className="-mb-2 flex flex-wrap items-center gap-2">
            <Select value={picked} onValueChange={(v) => setParam({ strategy: v === ANY ? null : v })}>
              <SelectTrigger className="w-72 max-w-full" aria-label={t("portfolio.strategyLabel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={ANY}>{t("portfolio.allStrategies")}</SelectItem>
                  {strategies.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.removed ? t("portfolio.deleted", { name: s.name }) : s.archived ? t("portfolio.closed", { name: s.name }) : s.name}
                    </SelectItem>
                  ))}
                  {picked === BY_HAND && <SelectItem value={BY_HAND}>{t("portfolio.byHand")}</SelectItem>}
                  {!known && <SelectItem value={picked}>{t("portfolio.unknownStrategy")}</SelectItem>}
                </SelectGroup>
              </SelectContent>
            </Select>
            {both ? (
              <SegmentedControl
                size="default"
                value={q.data.mode}
                onValueChange={(v) => setParam({ mode: v, strategy: null })}
                aria-label={t("portfolio.modeLabel")}
                width="full"
                className="sm:ml-auto sm:w-fit"
              >
                <SegmentedControlItem value="live">{t("portfolio.live")}</SegmentedControlItem>
                <SegmentedControlItem value="paper">{t("portfolio.paper")}</SegmentedControlItem>
              </SegmentedControl>
            ) : (
              q.data.mode === "paper" && <span className="text-sm text-muted-foreground sm:ml-auto">{t("portfolio.paperOnly")}</span>
            )}
          </div>
          {q.data.positions.length === 0 ? (
            <EmptyState icon={ChartNoAxesCombinedIcon} title={t("portfolio.emptyScope")} />
          ) : (
            <div
              className={cn(
                "flex flex-col gap-8 transition-opacity min-[137.5rem]:grid min-[137.5rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_22rem] min-[137.5rem]:items-start",
                q.isPlaceholderData && "opacity-60",
              )}
            >
              <Summary portfolio={q.data} />
              {/* A very wide screen holds the whole page side by side: the result, the assets, then where they are. */}
              <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_22rem] min-[137.5rem]:contents">
                <AssetTable rows={rows} portfolio={q.data} scope={scope} />
                <div className="grid gap-8 md:max-xl:grid-cols-2">
                  <Breakdown portfolio={q.data} onStrategy={(id) => setParam({ strategy: id })} />
                  <Movers rows={rows} />
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
