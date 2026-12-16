import { useMemo, type ComponentType, type ReactNode, type SVGProps } from "react";
import type { Overview } from "@diversify/shared";
import { ArrowDownToLineIcon, CircleCheckIcon, FuelIcon, RefreshCwIcon, RepeatIcon, ShoppingBagIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/common/section";
import { useDeposits } from "@/hooks/use-activity";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatDateTime, formatFeeUsd, formatInt, formatPct, formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { periodDeposits, periodStats } from "./home-stats-model";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
type Pulse = { tone: "ok" | "warn" | "stop"; text: string };

const PULSE_DOT = { ok: "bg-success", warn: "bg-warning", stop: "bg-danger" } as const;
const PIP_LIMIT = 12;

/** One figure of the period: what it is (icon and name), the value, one line of context. A long value wraps, never pushes a neighbour. */
function Stat({
  icon: Icon,
  label,
  value,
  hint,
  extra,
  loading,
}: {
  icon: Icon;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  extra?: ReactNode;
  loading: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 lg:border-l lg:border-border/70 lg:pl-5 lg:first:border-l-0 lg:first:pl-0">
      <dt className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </dt>
      <dd className="text-2xl leading-tight font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">
        {loading ? <Skeleton className="h-7 w-16" /> : value}
      </dd>
      <dd className="flex min-h-4 items-center gap-2 text-xs text-muted-foreground tabular-nums">
        {!loading && hint}
        {!loading && extra}
      </dd>
    </div>
  );
}

/** A thin bar for a share: decoration only, the number beside it says the same. */
function ShareBar({ share }: { share: number }) {
  return (
    <span aria-hidden="true" className="block h-1 w-full max-w-24 min-w-12 flex-1 overflow-hidden rounded-full bg-muted">
      <span className="block h-full rounded-full bg-success" style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} />
    </span>
  );
}

/**
 * The top of Home in two parts: what is true now (whether buying runs, how many strategies are on) and what happened
 * over the last 30 days (bought, success rate, network fee, deposits). No portfolio total on purpose: the point is
 * steady accumulation, not watching a figure move.
 */
export function HomeStatus({ overview }: { overview: Overview }) {
  const t = useT();
  const analytics = useAnalytics("30d", true);
  const deposits = useDeposits({ limit: 500, offset: 0 });
  const { activeStrategies, strategies } = overview.counts;

  // Failed and held buys have their own lines at the top of Home; this pill says only whether buying runs.
  const pulse: Pulse = overview.killSwitch
    ? { tone: "stop", text: t("home.pulse.stopped") }
    : !overview.vault.unlocked && overview.vault.initialized
      ? { tone: "warn", text: t("home.pulse.locked") }
      : activeStrategies === 0
        ? { tone: "warn", text: t("home.pulse.noStrategies") }
        : { tone: "ok", text: t.plural("home.pulse.ok", activeStrategies) };

  const stats = useMemo(() => (analytics.data ? periodStats(analytics.data) : null), [analytics.data]);
  const funded = useMemo(() => (deposits.data ? periodDeposits(deposits.data, Date.now()) : null), [deposits.data]);
  const loadingStats = analytics.isPending;
  const nothingTried = stats !== null && stats.buys === 0 && stats.failed === 0;

  const pillClass = cn(
    "inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-xl border px-2.5 py-0.5 text-xs font-medium",
    pulse.tone === "ok" ? "text-muted-foreground" : pulse.tone === "warn" ? "border-warning/40 text-warning" : "border-danger/40 text-danger",
  );

  return (
    <Surface className="flex flex-col gap-4 p-4 md:p-5">
      <h2 className="sr-only">{t("home.widget.status.name")}</h2>

      {/* Now */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("home.stats.now")}</h3>
          <p className={pillClass}>
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", PULSE_DOT[pulse.tone], pulse.tone !== "ok" && "motion-safe:animate-pulse")}
            />
            <span>{pulse.text}</span>
          </p>
        </div>
        <dl className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <dt className="flex items-center gap-1.5 text-muted-foreground">
            <RepeatIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {t("home.stats.active")}
          </dt>
          <dd className="font-semibold tabular-nums">
            {formatInt(activeStrategies)} <span className="font-normal text-muted-foreground">{t("home.stats.activeHint", { total: strategies })}</span>
          </dd>
          {strategies > 0 && strategies <= PIP_LIMIT && (
            <dd aria-hidden="true" className="flex gap-1">
              {Array.from({ length: strategies }, (_, i) => (
                <span key={i} className={cn("size-2 rounded-full", i < activeStrategies ? "bg-foreground/70" : "ring-1 ring-foreground/25 ring-inset")} />
              ))}
            </dd>
          )}
        </dl>
      </div>

      {/* The period */}
      <div className="flex flex-col gap-3 border-t border-border/70 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t("home.stats.label")} · {t("home.stats.last30")}
          </h3>
          {analytics.isError && stats && (
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-warning">
              <span>{t("home.stats.stale", { time: formatDateTime(new Date(analytics.dataUpdatedAt).toISOString()) })}</span>
              <Button variant="link" size="xs" className="h-auto p-0" onClick={() => void analytics.refetch()}>
                {t("common.tryAgain")}
              </Button>
            </p>
          )}
        </div>

        {analytics.isError && !stats ? (
          <div role="alert" className="flex min-h-control-regular flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <TriangleAlertIcon className="size-4 shrink-0 text-danger" aria-hidden="true" />
            <p className="min-w-0 flex-1" title={analytics.error instanceof Error ? analytics.error.message : undefined}>
              {t("home.stats.failed")}
            </p>
            <Button variant="outline" size="sm" loading={analytics.isFetching} onClick={() => void analytics.refetch()}>
              <RefreshCwIcon data-icon="inline-start" />
              {t("common.tryAgain")}
            </Button>
          </div>
        ) : (
          <dl aria-label={`${t("home.stats.label")} · ${t("home.stats.last30")}`} className="grid grid-cols-2 gap-x-5 gap-y-4 lg:grid-cols-4">
            <Stat
              icon={ShoppingBagIcon}
              label={t("home.stats.volume")}
              value={stats ? formatUsdWhole(stats.volumeUsd) : "—"}
              hint={stats && (stats.buys === 0 ? t("home.stats.noBuys") : t.plural("home.stats.volumeHint", stats.buys))}
              loading={loadingStats}
            />
            <Stat
              icon={CircleCheckIcon}
              label={t("home.stats.success")}
              value={stats?.successPct == null ? "—" : formatPct(stats.successPct, { digits: 0 })}
              hint={
                stats &&
                (nothingTried || stats.successRate === null
                  ? t("home.stats.noTries")
                  : stats.failed > 0
                    ? t("home.stats.successOf", { failed: formatInt(stats.failed), total: formatInt(stats.buys + stats.failed) })
                    : stats.successRate === 1
                      ? t("home.stats.noFailures")
                      : undefined)
              }
              extra={stats?.successRate != null && <ShareBar share={stats.successRate} />}
              loading={loadingStats}
            />
            <Stat
              icon={FuelIcon}
              label={t("home.stats.fee")}
              value={stats?.avgFeeUsd == null ? "—" : formatFeeUsd(stats.avgFeeUsd)}
              hint={
                stats && (stats.feeSharePct === null ? t("home.stats.noFee") : t("home.stats.feeHint", { share: formatPct(stats.feeSharePct, { digits: 1 }) }))
              }
              loading={loadingStats}
            />
            <Stat
              icon={ArrowDownToLineIcon}
              label={t("home.stats.deposits")}
              value={funded ? formatUsdWhole(funded.usd) : "—"}
              hint={
                deposits.isError && !funded ? (
                  <span className="inline-flex flex-wrap items-center gap-x-2 text-warning">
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
    </Surface>
  );
}
