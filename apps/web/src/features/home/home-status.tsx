import { useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import type { Overview } from "@diversify/shared";
import { ArrowRightIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/common/notice";
import { Surface } from "@/components/common/section";
import { useDeposits } from "@/hooks/use-activity";
import { useAnalytics } from "@/hooks/use-analytics";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDateTime, formatDay, formatInt, formatPct, formatUsd, formatUsdWhole, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { boughtSeries, feePerBuySeries, formatFeeCents, orderStrategies, periodDeposits, periodStats, soonestBuy, utcDay } from "./home-stats-model";
import { useHomeLayout } from "./layout";
import { CountDots, MicroBars, ShareRing, TrendLine } from "./status-charts";
import { StatusStrategies } from "./status-strategies";

type Pulse = { tone: "ok" | "warn" | "stop"; text: string };
const PULSE_DOT = { ok: "bg-success", warn: "bg-warning", stop: "bg-danger" } as const;

/** A secondary figure: its name, the value with a small glyph beside it, one muted line. A long value wraps, never pushes a neighbour. */
function Figure({ label, value, glyph, hint, loading }: { label: string; value: ReactNode; glyph?: ReactNode; hint?: ReactNode; loading: boolean }) {
  return (
    // Three rows shared with the neighbours (subgrid): a label that wraps in one language keeps the values on one line.
    <div className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-1 @3xl:border-l @3xl:border-border/70 @3xl:pl-6 @3xl:first:border-l-0 @3xl:first:pl-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
        {loading ? (
          <Skeleton className="h-6 w-20" />
        ) : (
          <>
            <span className="text-xl leading-7 font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{value}</span>
            {glyph}
          </>
        )}
      </dd>
      <dd className="min-h-5 text-sm text-muted-foreground tabular-nums">{!loading && hint}</dd>
    </div>
  );
}

/** A very wide card sets the figures beside the total instead of under it. */
const cardClass = (figures: boolean) =>
  cn("flex flex-col gap-5 p-5 md:p-6", figures && "@[110rem]:grid @[110rem]:grid-cols-2 @[110rem]:items-end @[110rem]:gap-x-16");

/**
 * The top of Home: one figure first — everything bought, the money that reached its destination or stays in the
 * strategy wallets — with its last 30 days as a line beside it; then four quiet figures (success rate, fee per buy,
 * running strategies, deposits) and, when the Strategies block is not on Home, the first few strategies.
 */
export function HomeStatus({ overview }: { overview: Overview }) {
  const t = useT();
  const recent = useAnalytics("30d", true);
  const all = useAnalytics("all", true);
  const deposits = useDeposits({ limit: 500, offset: 0 });
  const strategies = useStrategies();
  const strategiesOnHome = useHomeLayout().some((i) => i.id === "strategies");
  const { activeStrategies, strategies: strategyCount } = overview.counts;

  // Failed and held buys have their own lines at the top of Home; this pill says only whether buying runs.
  const pulse: Pulse = overview.killSwitch
    ? { tone: "stop", text: t("home.pulse.stopped") }
    : !overview.vault.unlocked && overview.vault.initialized
      ? { tone: "warn", text: t("home.pulse.locked") }
      : activeStrategies === 0
        ? { tone: "warn", text: t("home.pulse.noStrategies") }
        : { tone: "ok", text: t.plural("home.pulse.ok", activeStrategies) };

  const today = utcDay(Date.now());
  const stats = useMemo(() => (recent.data ? periodStats(recent.data) : null), [recent.data]);
  const fees = useMemo(() => (recent.data ? feePerBuySeries(recent.data.daily, today) : null), [recent.data, today]);
  // The all-time history when it loaded; otherwise the 30 days alone, labelled as such.
  const history = all.data ?? (all.isError ? recent.data : undefined);
  const series = useMemo(() => (history ? boughtSeries(history.daily, today) : null), [history, today]);
  const trendValues = useMemo(() => series?.map((p) => p.total) ?? [], [series]);
  const funded = useMemo(() => (deposits.data ? periodDeposits(deposits.data, Date.now()) : null), [deposits.data]);
  const ordered = useMemo(() => orderStrategies(strategies.data ?? []), [strategies.data]);
  const nextBuyAt = soonestBuy(ordered);

  const allTime = Boolean(all.data);
  const total = series?.at(-1)?.total ?? null;
  const recentUsd = series ? series.reduce((n, p) => n + p.usd, 0) : null;
  const nothingYet = total === 0 && stats !== null && stats.buys === 0 && stats.failed === 0;
  const loadingFigures = recent.isPending;
  const figuresFailed = recent.isError && !stats;

  const pillClass = cn(
    "inline-flex min-h-6 max-w-full items-center gap-1.5 self-start rounded-xl border px-2.5 py-0.5 text-xs font-medium @md:ml-auto",
    pulse.tone === "ok" ? "text-muted-foreground" : pulse.tone === "warn" ? "border-warning/40 text-warning" : "border-danger/40 text-danger",
  );

  const retry = () => {
    void recent.refetch();
    if (all.isError) void all.refetch();
  };

  return (
    <div className="@container min-w-0">
      <Surface className={cardClass(!nothingYet)}>
        <h2 className="sr-only">{t("home.widget.status.name")}</h2>

        {/* The hero: the total, and its last 30 days as a line. */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-col-reverse gap-3 @md:flex-row @md:items-center @md:justify-between">
            {!nothingYet && <p className="text-sm text-muted-foreground">{allTime || !history ? t("home.stats.total") : t("home.stats.bought30")}</p>}
            <p className={pillClass}>
              <span
                aria-hidden="true"
                className={cn("size-1.5 shrink-0 rounded-full", PULSE_DOT[pulse.tone], pulse.tone !== "ok" && "motion-safe:animate-pulse")}
              />
              <span>{pulse.text}</span>
            </p>
          </div>

          {nothingYet ? (
            <div className="flex flex-col gap-1">
              <p className="text-xl font-semibold tracking-tight">{t("home.summary.nothingBought")}</p>
              <EmptyNextStep strategies={strategyCount} active={activeStrategies} />
            </div>
          ) : (
            <div className="grid gap-x-10 gap-y-4 @3xl:grid-cols-[minmax(13rem,auto)_minmax(0,1fr)] @3xl:items-end">
              <div className="flex min-w-0 flex-col gap-1">
                <div className="min-h-11 text-4xl leading-tight font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">
                  {total !== null ? formatUsdWhole(total) : all.isPending || recent.isPending ? <Skeleton className="my-1 h-9 w-44" /> : "—"}
                </div>
                <p className="min-h-5 text-sm text-muted-foreground tabular-nums">
                  {recentUsd !== null &&
                    (recentUsd === 0
                      ? t("home.stats.noBuys")
                      : allTime
                        ? t("home.stats.recent", { amount: `+${formatUsdWhole(recentUsd)}` })
                        : stats && t.plural("home.stats.volumeHint", stats.buys))}
                </p>
              </div>
              {series ? (
                <TrendLine
                  values={trendValues}
                  summary={t("home.stats.chart", {
                    from: formatUsdWhole(series[0]?.total ?? 0),
                    to: formatUsdWhole(series.at(-1)?.total ?? 0),
                  })}
                  describe={(i) =>
                    t("home.stats.chartDay", {
                      day: formatDay(series[i]?.day ?? ""),
                      amount: formatUsd(series[i]?.usd ?? 0),
                      total: formatUsdWhole(series[i]?.total ?? 0),
                    })
                  }
                  tip={(i) => {
                    const point = series[i];
                    if (!point) return null;
                    return (
                      <span className="flex flex-col gap-1 tabular-nums">
                        <time dateTime={point.day} className="font-medium text-muted-foreground">
                          {formatDay(point.day)}
                        </time>
                        <span className="text-base leading-tight font-semibold tracking-tight">
                          {point.usd > 0 ? `+${formatUsd(point.usd)}` : t("home.stats.noneThatDay")}
                        </span>
                        <span className="mt-1 border-t border-border/70 pt-1.5 text-muted-foreground">
                          {t("home.stats.tipTotal", { amount: formatUsdWhole(point.total) })}
                        </span>
                      </span>
                    );
                  }}
                />
              ) : (
                <Skeleton className="h-16 w-full" />
              )}
            </div>
          )}
        </div>

        {/* The secondary figures of the last 30 days, and the strategies now. */}
        {!nothingYet && (
          <div className="flex flex-col gap-3 border-t border-border/70 pt-4 @[110rem]:border-t-0 @[110rem]:pt-0">
            <div className="flex min-h-5 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("home.stats.period")}</h3>
              {recent.isError && stats && (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-warning">
                  <span>{t("home.stats.stale", { time: formatDateTime(new Date(recent.dataUpdatedAt).toISOString()) })}</span>
                  <Button variant="link" size="xs" className="h-auto p-0" onClick={retry}>
                    {t("common.tryAgain")}
                  </Button>
                </p>
              )}
            </div>
            {figuresFailed ? (
              <Notice
                role="alert"
                tone="warning"
                title={t("home.stats.failed")}
                actions={
                  <Button variant="ghost" loading={recent.isFetching} onClick={retry}>
                    <RefreshCwIcon data-icon="inline-start" />
                    {t("common.tryAgain")}
                  </Button>
                }
              />
            ) : (
              <dl aria-label={t("home.stats.period")} className="grid grid-cols-2 gap-x-5 gap-y-5 @3xl:grid-cols-4">
                <Figure
                  label={t("home.stats.success")}
                  value={stats?.successPct == null ? "—" : formatPct(stats.successPct, { digits: 0 })}
                  glyph={stats?.successRate != null && <ShareRing share={stats.successRate} />}
                  hint={
                    stats &&
                    (stats.successRate === null
                      ? t("home.stats.noTries")
                      : stats.failed > 0
                        ? t("home.stats.successOf", { failed: formatInt(stats.failed), total: formatInt(stats.buys + stats.failed) })
                        : stats.successRate === 1
                          ? t("home.stats.noFailures")
                          : undefined)
                  }
                  loading={loadingFigures}
                />
                <Figure
                  label={t("home.stats.fee")}
                  value={formatFeeCents(stats?.avgFeeUsd)}
                  glyph={stats?.avgFeeUsd != null && fees && <MicroBars values={fees} />}
                  hint={
                    stats &&
                    (stats.feeSharePct === null ? t("home.stats.noFee") : t("home.stats.feeHint", { share: formatPct(stats.feeSharePct, { digits: 1 }) }))
                  }
                  loading={loadingFigures}
                />
                <Figure
                  label={t("home.stats.active")}
                  value={
                    <>
                      {formatInt(activeStrategies)}{" "}
                      <span className="text-base font-normal text-muted-foreground">{t("home.stats.activeHint", { total: strategyCount })}</span>
                    </>
                  }
                  glyph={<CountDots on={activeStrategies} total={strategyCount} />}
                  hint={nextBuyAt && t("home.stats.nextBuy", { when: timeUntil(nextBuyAt) })}
                  loading={false}
                />
                <Figure
                  label={t("home.stats.deposits")}
                  value={funded ? formatUsdWhole(funded.usd) : "—"}
                  hint={
                    deposits.isError && !funded ? (
                      <span className="inline-flex items-center gap-x-2 text-warning">
                        {t("home.stats.notLoaded")}
                        <Button variant="link" size="xs" className="h-auto p-0" onClick={() => void deposits.refetch()}>
                          {t("common.tryAgain")}
                        </Button>
                      </span>
                    ) : (
                      funded && (funded.more ? t("home.stats.depositsMore", { count: funded.count }) : t.plural("home.stats.depositsHint", funded.count))
                    )
                  }
                  loading={deposits.isPending && !deposits.isError}
                />
              </dl>
            )}
          </div>
        )}

        {!strategiesOnHome && ordered.length > 0 && (
          <div className="@[110rem]:col-span-2 empty:hidden">
            <StatusStrategies strategies={ordered} />
          </div>
        )}
      </Surface>
    </div>
  );
}

/** The one step that leads to a first buy. */
function EmptyNextStep({ strategies, active }: { strategies: number; active: number }) {
  const t = useT();
  if (active > 0) return <p className="text-sm text-muted-foreground">{t("home.stats.emptyDeposit")}</p>;
  const [text, to, link] =
    strategies === 0
      ? [t("home.stats.emptyCreate"), "/strategies?new=1", t("home.brief.newStrategy")]
      : [t("home.stats.emptyTurnOn"), "/strategies", t("home.brief.all")];
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span>{text}</span>
      <Link
        to={to}
        className="inline-flex items-center gap-1 rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {link}
        <ArrowRightIcon className="size-3.5" aria-hidden="true" />
      </Link>
    </p>
  );
}
