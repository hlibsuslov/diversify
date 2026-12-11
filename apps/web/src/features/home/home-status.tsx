import { useMemo, type ReactNode } from "react";
import type { Overview } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/common/section";
import { useDeposits } from "@/hooks/use-activity";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatInt, formatUsd, formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const DAY_MS = 86_400_000;

type Pulse = { tone: "ok" | "warn" | "stop"; text: string };

function Stat({ label, value, hint, loading }: { label: string; value: ReactNode; hint?: ReactNode; loading: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 lg:border-l lg:border-border/70 lg:pl-6 lg:first:border-l-0 lg:first:pl-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="truncate text-3xl leading-none font-semibold tracking-tight tabular-nums">{loading ? <Skeleton className="h-8 w-16" /> : value}</dd>
      <dd className="h-4 truncate text-xs text-muted-foreground">{!loading && hint}</dd>
    </div>
  );
}

/**
 * The calm top of Home: one sentence on whether everything works, then the numbers that matter. No portfolio total
 * on purpose: the point is steady accumulation, not watching a figure move.
 */
export function HomeStatus({ overview }: { overview: Overview }) {
  const t = useT();
  const analytics = useAnalytics("30d", true);
  const deposits = useDeposits({ limit: 500, offset: 0 });
  const { failed24h, held, activeStrategies, strategies } = overview.counts;

  const pulse: Pulse = overview.killSwitch
    ? { tone: "stop", text: t("home.pulse.stopped") }
    : !overview.vault.unlocked && overview.vault.initialized
      ? { tone: "warn", text: t("home.pulse.locked") }
      : failed24h > 0 || held > 0
        ? { tone: "warn", text: t.plural("home.pulse.attention", failed24h + held) }
        : activeStrategies === 0
          ? { tone: "warn", text: t("home.pulse.noStrategies") }
          : { tone: "ok", text: t.plural("home.pulse.ok", activeStrategies) };

  const a = analytics.data;
  const buys = a ? a.daily.reduce((n, d) => n + d.buys, 0) : null;
  const success = a?.totals.successRate ?? null;
  const avgFee = a && buys ? a.totals.feesUsd / buys : null;
  const holdings = useMemo(() => {
    const tokens = new Set<string>();
    const chains = new Set<string>();
    for (const s of a?.strategies ?? []) {
      for (const h of s.holdings) {
        if (!h.valueUsd || h.valueUsd <= 0) continue;
        tokens.add(`${s.chain}:${h.token}`);
        chains.add(s.chain);
      }
    }
    return { tokens: tokens.size, chains: chains.size };
  }, [a]);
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
  const period = t("home.stats.last30");

  return (
    <Surface className="flex flex-col divide-y overflow-hidden">
      <p className="flex items-center gap-3 p-6 text-xl font-medium md:px-8 md:py-7 md:text-2xl">
        <span
          aria-hidden="true"
          className={cn("size-3 shrink-0 rounded-full", pulse.tone === "ok" ? "bg-success" : pulse.tone === "warn" ? "bg-warning" : "bg-danger")}
        />
        {pulse.text}
      </p>
      <dl aria-label={t("home.stats.label")} className="grid grid-cols-2 gap-x-6 gap-y-7 p-6 sm:grid-cols-3 md:p-8 lg:grid-cols-6">
        <Stat label={t("home.stats.buys")} value={a ? formatInt(buys) : "—"} hint={period} loading={loadingStats} />
        <Stat label={t("home.stats.success")} value={success === null ? "—" : `${Math.round(success * 100)}%`} hint={period} loading={loadingStats} />
        <Stat label={t("home.stats.fee")} value={avgFee === null ? "—" : formatUsd(avgFee)} hint={t("home.stats.feeHint")} loading={loadingStats} />
        <Stat
          label={t("home.stats.tokens")}
          value={a ? formatInt(holdings.tokens) : "—"}
          hint={holdings.chains > 0 ? t.plural("home.stats.tokensHint", holdings.chains) : undefined}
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
