import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { Overview, Strategy } from "@diversify/shared";
import { ArrowRightIcon, RefreshCwIcon, RepeatIcon, CircleCheckIcon, FuelIcon, ArrowDownToLineIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Mascot } from "@/components/common/mascot";
import { Notice } from "@/components/common/notice";
import { Surface } from "@/components/common/section";
import { useDeposits } from "@/hooks/use-activity";
import { useAnalytics } from "@/hooks/use-analytics";
import { useCalmMood } from "@/hooks/use-calm-mood";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDayOfYear, formatDateTime, formatDays, formatInt, formatMonth, formatPct, formatUsd, formatUsdWhole, timeUntil } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  formatFeeCents,
  orderStrategies,
  PERIODS,
  type Period,
  type PeriodStats,
  periodDays,
  periodDeposits,
  periodStats,
  type PurchaseBar,
  purchaseBars,
  soonestBuy,
} from "./home-stats-model";
import { useHomeLayout } from "./layout";
import { PurchaseBars } from "./purchase-bars";
import { StatusStrategies } from "./status-strategies";

/** As tall as the bars with their dates, so nothing moves when they arrive. */
const CHART = "h-26";

/** One of the four figures: its name, the value, one muted line. */
function Figure({
  icon: Icon,
  label,
  value,
  hint,
  loading = false,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  loading?: boolean;
}) {
  return (
    // Three rows shared with the neighbours (subgrid): a label that wraps in one language keeps the values on one line.
    <div className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-0.5">
      <dt className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {label}
      </dt>
      <dd className="min-h-7 text-xl leading-7 font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">
        {loading ? <Skeleton className="h-6 w-20" /> : value}
      </dd>
      <dd className="min-h-5 text-[13px] text-muted-foreground tabular-nums">{!loading && hint}</dd>
    </div>
  );
}

/**
 * The top of Home: everything bought since the first buy, what the chosen period added, and that period as bars; under it four figures. The
 * strategies are always as they are now, the other three are of the period. Without the Strategies block on Home, the first few are here.
 */
export function HomeStatus({ overview }: { overview: Overview }) {
  const t = useT();
  const [period, setPeriod] = useState<Period>("30");
  // All periods are cut from the one history, so the total, the bars and the figures can't disagree and a switch asks for nothing.
  const history = useAnalytics("all", true);
  const strategies = useStrategies();
  const strategiesOnHome = useHomeLayout().some((i) => i.id === "strategies");

  const daily = history.data?.daily;
  const shown = useMemo(() => {
    if (!daily) return null;
    const days = periodDays(daily, period, Date.now());
    return { stats: periodStats(daily, days), ...purchaseBars(daily, days) };
  }, [daily, period]);
  const ordered = useMemo(() => orderStrategies(strategies.data ?? []), [strategies.data]);
  const nothingYet = daily !== undefined && daily.every((d) => d.buys + d.failed === 0);
  const failed = history.isError && !daily;
  const retry = () => void history.refetch();

  return (
    <div className="@container min-w-0">
      <Surface className="flex flex-col gap-5 p-4 md:p-5">
        <h2 className="sr-only">{t("home.widget.status.name")}</h2>
        {nothingYet ? (
          <NothingBought strategies={overview.counts.strategies} active={overview.counts.activeStrategies} />
        ) : (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 @3xl:gap-x-12 @3xl:grid-cols-[minmax(13rem,auto)_minmax(0,1fr)]">
              <p className="self-center text-sm text-muted-foreground">{t("home.stats.total")}</p>
              <PeriodSelect value={period} onChange={setPeriod} />
              <div className="flex flex-col gap-1 @max-3xl:col-span-2">
                <div className="min-h-11 text-4xl @3xl:text-5xl leading-11 font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">
                  {shown ? formatUsdWhole(shown.bars.at(-1)?.total) : failed ? "—" : <Skeleton className="my-1 h-9 w-44" />}
                </div>
                <div className="min-h-5 text-sm text-muted-foreground tabular-nums">{shown && <InPeriod period={period} stats={shown.stats} />}</div>
                {history.isError && daily && (
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-warning">
                    <span>{t("home.stats.stale", { time: formatDateTime(new Date(history.dataUpdatedAt).toISOString()) })}</span>
                    <TryAgain onClick={retry} />
                  </p>
                )}
              </div>
              <div className="min-w-0 @max-3xl:col-span-2 @max-3xl:mt-3">
                {shown ? (
                  // Another period is another chart: the bar that was read is not in it.
                  <Purchases key={period} period={period} {...shown} />
                ) : failed ? (
                  <Notice
                    role="alert"
                    tone="warning"
                    title={t("home.stats.failed")}
                    actions={
                      <Button variant="ghost" loading={history.isFetching} onClick={retry}>
                        <RefreshCwIcon data-icon="inline-start" />
                        {t("common.tryAgain")}
                      </Button>
                    }
                  />
                ) : (
                  <Skeleton className={cn("w-full", CHART)} />
                )}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-4 rounded-2xl bg-muted/45 px-3 py-3 @3xl:grid-cols-4 @3xl:gap-x-6 @3xl:px-5">
              <ActiveFigure overview={overview} strategies={ordered} />
              <BuyFigures stats={shown?.stats ?? null} loading={history.isPending} />
              <DepositsFigure from={period === "all" ? null : (shown?.stats.from ?? periodDays([], period, Date.now()).from)} />
            </dl>
          </>
        )}
        {!strategiesOnHome && ordered.length > 0 && <StatusStrategies strategies={ordered} />}
      </Surface>
    </div>
  );
}

function PeriodSelect({ value, onChange }: { value: Period; onChange: (period: Period) => void }) {
  const t = useT();
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Period)}>
      <SelectTrigger
        size="sm"
        aria-label={t("home.stats.period")}
        className="-mr-2 justify-self-end border-transparent text-muted-foreground dark:bg-transparent"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {PERIODS.map((p) => (
          <SelectItem key={p} value={p}>
            {t(`home.stats.periods.${p}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const TryAgain = ({ onClick }: { onClick: () => void }) => {
  const t = useT();
  return (
    <Button variant="link" size="xs" className="h-auto p-0" onClick={onClick}>
      {t("common.tryAgain")}
    </Button>
  );
};

/** What the period added to the total. All time added all of it: then it says since when. */
function InPeriod({ period, stats }: { period: Period; stats: PeriodStats }) {
  const t = useT();
  const rich = useRich();
  if (period === "all") return t("home.stats.since", { date: formatDayOfYear(stats.from) });
  if (stats.volumeUsd === 0) return t(`home.stats.none.${period}`);
  return rich(`home.stats.recent.${period}`, { amount: <span className="font-medium text-chart-1">{formatUsdWhole(stats.volumeUsd)}</span> });
}

function Purchases({ period, stats, unit, bars }: { period: Period; stats: PeriodStats; unit: "day" | "week" | "month"; bars: PurchaseBar[] }) {
  const t = useT();
  const values = useMemo(() => bars.map((b) => b.usd), [bars]);
  const bar = (i: number) => bars[i] as PurchaseBar;
  // A month that is all there is called by its name; one cut by the period or by today, by its days.
  const whole = ({ from, to }: PurchaseBar) => from.endsWith("-01") && new Date(Date.parse(to) + 86_400_000).getUTCDate() === 1;
  const name = (b: PurchaseBar) => (unit === "month" && whole(b) ? formatMonth(b.from, true) : formatDays(b.from, b.to));
  return (
    <PurchaseBars
      values={values}
      summary={t("home.stats.chart", { period: t(`home.stats.periods.${period}`), amount: formatUsd(stats.volumeUsd) })}
      tick={(i) => (unit === "month" ? formatMonth(bar(i).from, bars.length > 13) : formatDays(bar(i).from))}
      describe={(i) => t("home.stats.chartBar", { day: name(bar(i)), amount: formatUsd(bar(i).usd), total: formatUsdWhole(bar(i).total) })}
      tip={(i) => (
        <span className="flex flex-col gap-0.5 tabular-nums">
          <span className="text-muted-foreground">{name(bar(i))}</span>
          <span className="text-sm font-semibold">
            {bar(i).usd > 0 ? t("home.stats.tipBought", { amount: formatUsd(bar(i).usd) }) : t("home.stats.noneThatDay")}
          </span>
          <span className="text-muted-foreground">{t("home.stats.tipTotal", { amount: formatUsdWhole(bar(i).total) })}</span>
        </span>
      )}
    />
  );
}

/** How many strategies are on, and whether they really buy: green only then. */
function ActiveFigure({ overview, strategies }: { overview: Overview; strategies: Strategy[] }) {
  const t = useT();
  const { activeStrategies: on, strategies: total } = overview.counts;
  const next = soonestBuy(strategies);
  const [dot, hint] = overview.killSwitch
    ? ["bg-danger", t("home.stats.stopped")]
    : !overview.vault.unlocked && overview.vault.initialized
      ? ["bg-warning", t("home.stats.locked")]
      : on === 0
        ? ["bg-foreground/25", t(total === 0 ? "home.stats.noneYet" : "home.stats.paused")]
        : ["bg-success", next ? t("home.stats.nextBuy", { when: timeUntil(next) }) : strategies.length > 0 && t("home.stats.onDeposit")];
  return (
    <Figure
      icon={RepeatIcon}
      label={t("home.stats.active")}
      value={
        <span className="flex items-center gap-2">
          <span aria-hidden="true" data-slot="status-dot" className={cn("size-2 shrink-0 rounded-full", dot)} />
          {t("home.stats.count", { on: formatInt(on), total: formatInt(total) })}
        </span>
      }
      hint={hint}
    />
  );
}

function BuyFigures({ stats, loading }: { stats: PeriodStats | null; loading: boolean }) {
  const t = useT();
  const pct = stats?.successPct ?? null;
  const share = stats?.feeSharePct ?? null;
  return (
    <>
      <Figure
        icon={CircleCheckIcon}
        label={t("home.stats.success")}
        value={formatPct(pct, { digits: pct !== null && Number.isInteger(pct) ? 0 : 1 })}
        hint={
          stats &&
          (pct === null
            ? t("home.stats.noTries")
            : stats.failed > 0
              ? t("home.stats.successOf", { failed: formatInt(stats.failed), total: formatInt(stats.buys + stats.failed) })
              : t("home.stats.noFailures"))
        }
        loading={loading}
      />
      <Figure
        icon={FuelIcon}
        label={t("home.stats.fee")}
        value={formatFeeCents(stats?.avgFeeUsd)}
        hint={
          stats &&
          (share === null
            ? t("home.stats.noFee")
            : t("home.stats.feeHint", { share: share > 0 && share < 0.05 ? `< ${formatPct(0.1, { digits: 1 })}` : formatPct(share, { digits: 1 }) }))
        }
        loading={loading}
      />
    </>
  );
}

function DepositsFigure({ from }: { from: string | null }) {
  const t = useT();
  const deposits = useDeposits({ limit: 500, offset: 0 });
  const funded = useMemo(() => (deposits.data ? periodDeposits(deposits.data, from) : null), [deposits.data, from]);
  return (
    <Figure
      icon={ArrowDownToLineIcon}
      label={t("home.stats.deposits")}
      value={funded ? `${formatUsdWhole(funded.usd)}${funded.more ? "+" : ""}` : "—"}
      hint={
        funded ? (
          funded.more ? (
            t("home.stats.depositsMore", { count: funded.count })
          ) : (
            t.plural("home.stats.depositsHint", funded.count)
          )
        ) : (
          <span className="inline-flex items-center gap-x-2 text-warning">
            {t("home.stats.notLoaded")}
            <TryAgain onClick={() => void deposits.refetch()} />
          </span>
        )
      }
      loading={deposits.isPending}
    />
  );
}

function NothingBought({ strategies, active }: { strategies: number; active: number }) {
  const t = useT();
  return (
    <div className="flex items-center gap-4">
      <Mascot mood={useCalmMood()} live="once" className="-my-2 -ml-2 size-20" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-xl font-semibold tracking-tight">{t("home.summary.nothingBought")}</p>
        <EmptyNextStep strategies={strategies} active={active} />
      </div>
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
