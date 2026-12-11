import { useMemo } from "react";
import { ReceiptIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/common/section";
import { ErrorState } from "@/components/common/states";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Widget } from "./widget-parts";

const monthKey = (monthsAgo: number): string => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1)).toISOString().slice(0, 7);
};

function MonthBar({ label, value, max, muted }: { label: string; value: number; max: number; muted?: boolean }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)_4.5rem] items-center gap-3 text-sm">
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span
          className={cn("block h-full rounded-full", muted ? "bg-muted-foreground/40" : "bg-primary")}
          style={{ width: `${max > 0 ? Math.max(2, (value / max) * 100) : 0}%` }}
        />
      </span>
      <span className="text-right font-medium tabular-nums">{formatUsd(value)}</span>
    </div>
  );
}

/** Network fees paid by buys in the current calendar month, next to the month before. */
export function FeeSpend() {
  const t = useT();
  // 90 days always cover this month and the whole of the last one.
  const analytics = useAnalytics("90d", true);
  const months = useMemo(() => {
    const daily = analytics.data?.daily;
    if (!daily) return null;
    const sum = (key: string) =>
      daily.filter((d) => d.day.startsWith(key)).reduce((n, d) => ({ fees: n.fees + d.feesUsd, buys: n.buys + d.buys }), { fees: 0, buys: 0 });
    return { now: sum(monthKey(0)), last: sum(monthKey(1)) };
  }, [analytics.data]);

  return (
    <Widget id="home-w-feeSpend" title={t("home.widget.feeSpend.name")}>
      {analytics.isPending ? (
        <Skeleton className="h-40 rounded-3xl" role="status" aria-label={t("home.fees.loading")} />
      ) : analytics.isError || !months ? (
        <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} className="rounded-3xl" />
      ) : (
        <Surface className="flex flex-col gap-6 p-5 md:p-6 @2xl:flex-row @2xl:items-center @2xl:gap-12">
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <ReceiptIcon className="size-4" aria-hidden="true" />
              {t("home.fees.thisMonth")}
            </p>
            <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{formatUsd(months.now.fees)}</p>
            <p className="text-sm text-muted-foreground">
              {months.now.buys > 0
                ? t.plural("home.fees.summary", months.now.buys, { avg: formatUsd(months.now.fees / months.now.buys) })
                : t("home.fees.none")}
            </p>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-3 border-t border-border/70 pt-5 @2xl:border-t-0 @2xl:pt-0">
            <MonthBar label={t("home.fees.thisMonth")} value={months.now.fees} max={Math.max(months.now.fees, months.last.fees)} />
            <MonthBar label={t("home.fees.lastMonth")} value={months.last.fees} max={Math.max(months.now.fees, months.last.fees)} muted />
          </div>
        </Surface>
      )}
    </Widget>
  );
}
