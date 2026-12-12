import { useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import type { Overview } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/common/section";
import { useDeposits } from "@/hooks/use-activity";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatInt, formatPct, formatUsd, formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const DAY_MS = 86_400_000;

type Pulse = { tone: "ok" | "warn" | "stop"; text: string };

function Stat({ label, value, hint, loading }: { label: string; value: ReactNode; hint?: ReactNode; loading: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 lg:border-l lg:border-border/70 lg:pl-5 lg:first:border-l-0 lg:first:pl-0">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-2xl leading-tight font-semibold tracking-tight tabular-nums">{loading ? <Skeleton className="h-7 w-16" /> : value}</dd>
      <dd className="h-4 truncate text-xs text-muted-foreground tabular-nums">{!loading && hint}</dd>
    </div>
  );
}

const PULSE_DOT = { ok: "bg-success", warn: "bg-warning", stop: "bg-danger" } as const;

/**
 * The top of Home: the numbers that say how buying goes over 30 days, with one small status pill for whether
 * everything works. No portfolio total on purpose: the point is steady accumulation, not watching a figure move.
 */
export function HomeStatus({ overview }: { overview: Overview }) {
  const t = useT();
  const analytics = useAnalytics("30d", true);
  const deposits = useDeposits({ limit: 500, offset: 0 });
  const { failed24h, held, activeStrategies, strategies } = overview.counts;

  const attention = failed24h + held;
  const pulse: Pulse = overview.killSwitch
    ? { tone: "stop", text: t("home.pulse.stopped") }
    : !overview.vault.unlocked && overview.vault.initialized
      ? { tone: "warn", text: t("home.pulse.locked") }
      : attention > 0
        ? { tone: "warn", text: t.plural("home.pulse.attention", attention) }
        : activeStrategies === 0
          ? { tone: "warn", text: t("home.pulse.noStrategies") }
          : { tone: "ok", text: t.plural("home.pulse.ok", activeStrategies) };

  const a = analytics.data;
  const totals = useMemo(
    () =>
      a
        ? a.daily.reduce((n, d) => ({ buys: n.buys + d.buys, volume: n.volume + d.volumeUsd, failed: n.failed + d.failed }), { buys: 0, volume: 0, failed: 0 })
        : null,
    [a],
  );
  const success = a?.totals.successRate ?? null;
  const avgFee = a && totals?.buys ? a.totals.feesUsd / totals.buys : null;
  const feeShare = a && totals?.volume ? (a.totals.feesUsd / totals.volume) * 100 : null;
  const funded = useMemo(() => {
    if (!deposits.data) return null;
    const since = Date.now() - 30 * DAY_MS;
    const recent = deposits.data.items.filter((d) => d.status !== "ignored" && Date.parse(d.detectedAt) >= since);
    // The list is capped; when it is full of recent rows the count is a floor.
    return {
      count: recent.length,
      usd: recent.reduce((n, d) => n + (d.usdValue ?? 0), 0),
      more: deposits.data.total > deposits.data.items.length && recent.length === deposits.data.items.length,
    };
  }, [deposits.data]);

  const loadingStats = analytics.isPending;
  const pill = (
    <>
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", PULSE_DOT[pulse.tone], pulse.tone !== "ok" && "animate-pulse")} />
      <span className="truncate">{pulse.text}</span>
    </>
  );
  const pillClass = cn(
    "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium",
    pulse.tone === "ok" ? "text-muted-foreground" : pulse.tone === "warn" ? "border-warning/40 text-warning" : "border-danger/40 text-danger",
  );

  return (
    <Surface className="flex flex-col gap-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t("home.stats.label")} · {t("home.stats.last30")}
        </h2>
        {attention > 0 && !overview.killSwitch ? (
          <Link to="/activity" className={cn(pillClass, "outline-none hover:bg-warning/10 focus-visible:ring-2 focus-visible:ring-ring/50")}>
            {pill}
          </Link>
        ) : (
          <p className={pillClass}>{pill}</p>
        )}
      </div>
      <dl aria-label={t("home.stats.label")} className="grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-3 lg:grid-cols-5">
        <Stat
          label={t("home.stats.volume")}
          value={totals ? formatUsdWhole(totals.volume) : "—"}
          hint={totals ? t.plural("home.stats.volumeHint", totals.buys) : undefined}
          loading={loadingStats}
        />
        <Stat
          label={t("home.stats.success")}
          value={success === null ? "—" : `${Math.round(success * 100)}%`}
          hint={totals && totals.failed > 0 ? t.plural("home.stats.successHint", totals.failed) : success === 1 ? t("home.stats.noFailures") : undefined}
          loading={loadingStats}
        />
        <Stat
          label={t("home.stats.fee")}
          value={avgFee === null ? "—" : formatUsd(avgFee)}
          hint={feeShare === null ? undefined : t("home.stats.feeHint", { share: formatPct(feeShare, { digits: 1 }) })}
          loading={loadingStats}
        />
        <Stat label={t("home.stats.active")} value={formatInt(activeStrategies)} hint={t("home.stats.activeHint", { total: strategies })} loading={false} />
        <Stat
          label={t("home.stats.deposits")}
          value={funded ? formatUsdWhole(funded.usd) : "—"}
          hint={funded ? (funded.more ? t("home.stats.depositsMore", { count: funded.count }) : t.plural("home.stats.depositsHint", funded.count)) : undefined}
          loading={deposits.isPending}
        />
      </dl>
    </Surface>
  );
}
