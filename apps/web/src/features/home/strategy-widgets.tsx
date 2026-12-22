import { useMemo } from "react";
import { Link } from "react-router";
import { CalendarClockIcon, ClockIcon, PiggyBankIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import { Progress } from "@/components/ui/progress";
import { ChainIcon } from "@/components/common/chain-icon";
import { Surface } from "@/components/common/section";
import { ErrorState } from "@/components/common/states";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDateTime, formatUsd, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { Widget, WidgetEmpty, WidgetLink, WidgetLoading } from "./widget-parts";

const SHOWN = 6;

/** What the pot must reach before it is spent, when the strategy has such a floor. */
function floorOf(s: Strategy): number | null {
  const floor = s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : s.minBatchUsd;
  return floor && floor > 0 ? floor : null;
}

function PotRow({ strategy: s }: { strategy: Strategy }) {
  const t = useT();
  const pot = s.state.potUsd ?? 0;
  const floor = floorOf(s);
  const reason = s.enabled ? serverText(s.state.waitingReason) : null;
  const note = !s.enabled
    ? t("home.pots.paused")
    : (reason ??
      (floor ? t("home.pots.progress", { target: formatUsd(floor) }) : s.state.nextRunAt ? t("home.pots.next", { when: timeUntil(s.state.nextRunAt) }) : null));
  return (
    <li className={cn("flex flex-col gap-2.5 px-5 py-4 sm:px-6", !s.enabled && "bg-muted/30")}>
      <div className="flex items-center gap-3">
        <ChainIcon chain={s.chain} size={20} />
        <p className="min-w-0 flex-1 truncate text-base font-semibold" title={s.name}>
          {s.name}
        </p>
        <p className="shrink-0 text-lg leading-none font-semibold tabular-nums">{formatUsd(pot)}</p>
      </div>
      {floor && <Progress value={Math.min(100, (pot / floor) * 100)} className="h-1.5" aria-label={t("home.pots.progress", { target: formatUsd(floor) })} />}
      {note && (
        <p className={cn("truncate text-sm", reason ? "text-info" : "text-muted-foreground")} title={note}>
          {note}
        </p>
      )}
    </li>
  );
}

/** Money sitting in pots: the total, and for each strategy how close it is to the next buy. */
export function PotsWaiting() {
  const t = useT();
  const { data, isPending, error, refetch } = useStrategies();
  const pots = useMemo(() => (data ?? []).filter((s) => (s.state.potUsd ?? 0) > 0).sort((a, b) => (b.state.potUsd ?? 0) - (a.state.potUsd ?? 0)), [data]);
  const total = pots.reduce((n, s) => n + (s.state.potUsd ?? 0), 0);

  return (
    <Widget id="home-w-pots" title={t("home.widget.pots.name")} action={<WidgetLink to="/strategies">{t("home.brief.all")}</WidgetLink>}>
      {isPending ? (
        <WidgetLoading label={t("home.pots.loading")} rows={2} />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} className="rounded-3xl" />
      ) : pots.length === 0 ? (
        <WidgetEmpty icon={PiggyBankIcon} title={t("home.pots.emptyTitle")} description={t("home.pots.emptyDesc")} />
      ) : (
        <Surface className="overflow-hidden">
          <p className="flex flex-wrap items-baseline gap-x-2 border-b border-border/70 px-5 py-4 sm:px-6">
            <span className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{formatUsd(total)}</span>
            <span className="text-sm text-muted-foreground">{t.plural("home.pots.count", pots.length)}</span>
          </p>
          <ul className="grid grid-cols-1 divide-y divide-border/70 @2xl:grid-cols-2 @2xl:divide-y-0">
            {pots.slice(0, SHOWN).map((s) => (
              <PotRow key={s.id} strategy={s} />
            ))}
          </ul>
        </Surface>
      )}
    </Widget>
  );
}

/** Buys that run on a timer, soonest first. */
export function NextBuys() {
  const t = useT();
  const { data, isPending, error, refetch } = useStrategies();
  const rows = useMemo(
    () =>
      (data ?? [])
        .filter((s) => s.enabled && s.state.nextRunAt)
        .sort((a, b) => (a.state.nextRunAt ?? "").localeCompare(b.state.nextRunAt ?? ""))
        .slice(0, SHOWN),
    [data],
  );

  return (
    <Widget id="home-w-nextBuys" title={t("home.widget.nextBuys.name")} action={<WidgetLink to="/strategies">{t("home.brief.all")}</WidgetLink>}>
      {isPending ? (
        <WidgetLoading label={t("home.next.loading")} rows={2} />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} className="rounded-3xl" />
      ) : rows.length === 0 ? (
        <WidgetEmpty icon={CalendarClockIcon} title={t("home.next.emptyTitle")} description={t("home.next.emptyDesc")} />
      ) : (
        <Surface className="overflow-hidden">
          <ul className="divide-y divide-border/70">
            {rows.map((s) => (
              <li key={s.id} className="relative flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-muted/50 sm:px-6">
                <ChainIcon chain={s.chain} size={24} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {/* Stretched link: the whole row opens Strategies. */}
                  <Link
                    to="/strategies"
                    className="truncate text-base font-semibold outline-none after:absolute after:inset-0 focus-visible:after:bg-foreground/10"
                  >
                    {s.name}
                  </Link>
                  <p className="truncate text-sm text-muted-foreground tabular-nums">{formatDateTime(s.state.nextRunAt)}</p>
                </div>
                <p className="hidden shrink-0 text-sm text-muted-foreground @xl:block">
                  <span className="tabular-nums">{formatUsd(s.state.potUsd ?? 0)}</span> {t("home.brief.inPot")}
                </p>
                <p className="flex shrink-0 items-center gap-1.5 text-base font-semibold">
                  <ClockIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span className="tabular-nums">{timeUntil(s.state.nextRunAt)}</span>
                </p>
              </li>
            ))}
          </ul>
        </Surface>
      )}
    </Widget>
  );
}
