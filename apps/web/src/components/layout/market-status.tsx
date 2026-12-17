import type { MarketPhase, MarketStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useMarketClock } from "@/hooks/use-market";
import { pricedBy, spanText, utcTimeText } from "@/lib/market-time";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The dot's colour backs up the word beside it; it never carries the meaning alone. */
const DOT: Record<MarketPhase, string> = {
  regular: "bg-success",
  pre: "bg-info",
  post: "bg-info",
  overnight: "bg-warning",
  closed: "bg-muted-foreground",
};

type Source = MarketStatus["sources"][number];

/** A source that is switched on and answering, one that keeps failing (its breaker is open), or one that is not set up. */
const sourceState = (s: Source): "live" | "failing" | "off" => (!s.configured ? "off" : s.state === "ok" ? "live" : "failing");
const SOURCE_TONE = { live: "success", failing: "warning", off: "neutral" } as const;

function SourceRow({ source }: { source: Source }) {
  const t = useT();
  const state = sourceState(source);
  const covers = [t("market.covers.regular"), source.extendedHours && t("market.covers.extended"), source.overnight && t("market.covers.overnight")].filter(
    Boolean,
  );
  return (
    <li className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-medium break-words">{source.label}</span>
        <span className="text-xs text-muted-foreground">{covers.join(" · ")}</span>
      </div>
      <Badge variant={SOURCE_TONE[state]} className="shrink-0">
        {t(`market.source.${state}`)}
      </Badge>
    </li>
  );
}

/**
 * The US session now in the top bar ("Pre-market · until 14:30 UTC"), and in a popover what comes next and which share price
 * sources are live, so the owner sees why a stock buy waits. The phase and its end are worked out here every minute from the same
 * calendar as the server; the sources come from GET /api/market. Hidden when the server does not answer.
 */
export function MarketStatusPill() {
  const t = useT();
  const clock = useMarketClock();
  if (clock.pending) return <Skeleton className="h-8 w-8 rounded-full sm:w-28" role="status" aria-label={t("market.loading")} />;
  if (clock.failed) return null;

  const { phase, nextPhase, nextChangeAt, now, coverage, status } = clock;
  const phaseLabel = t(`market.phase.${phase}`);
  const until = t("market.until", { time: utcTimeText(nextChangeAt, now) });
  const priced = coverage ? pricedBy(phase, coverage) : null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("market.trigger", { phase: phaseLabel, until })}
          // Between a phone and a wide screen the tabs take the top bar: the pill shrinks to its dot (its name says the rest).
          className="inline-flex h-8 shrink-0 items-center gap-2 rounded-full border border-border/70 px-2.5 text-xs font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-muted md:max-xl:size-8 md:max-xl:justify-center md:max-xl:px-0"
        >
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT[phase])} />
          <span className="whitespace-nowrap md:max-xl:sr-only">{phaseLabel}</span>
          <span aria-hidden="true" className="hidden whitespace-nowrap text-muted-foreground 2xl:inline">
            {until}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-1.5rem)] gap-3 p-4">
        <PopoverHeader>
          <PopoverTitle className="text-xs font-medium text-muted-foreground">{t("market.title")}</PopoverTitle>
          <p className="flex items-center gap-2 text-base font-semibold">
            <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[phase])} />
            {phaseLabel}
          </p>
          <p className="text-sm text-muted-foreground">
            {t("market.next", {
              phase: t(`market.phase.${nextPhase}`),
              time: utcTimeText(nextChangeAt, now),
              span: spanText(nextChangeAt.getTime() - now.getTime()),
            })}
          </p>
        </PopoverHeader>
        {priced !== null && <p className="text-sm">{priced > 0 ? t.plural("market.pricedNow", priced) : t("market.unpricedNow")}</p>}
        {status && status.sources.length > 0 && (
          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-xs font-medium text-muted-foreground">{t("market.sources")}</h3>
            <ul className="flex flex-col gap-2.5">
              {status.sources.map((s) => (
                <SourceRow key={s.id} source={s} />
              ))}
            </ul>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
