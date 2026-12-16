import { Link } from "react-router";
import { ArrowRightIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import { formatUsd, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const SHOWN = 3;

/** The pot floor a strategy waits for before it buys, when it has one. */
function floorOf(s: Strategy): number | null {
  const floor = s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : s.minBatchUsd;
  return floor && floor > 0 ? floor : null;
}

/** One muted value per strategy: when it buys next, or how full its pot is against the floor it waits for. */
function useNext() {
  const t = useT();
  return (s: Strategy): string => {
    if (!s.enabled) return t("home.brief.paused");
    if (s.state.nextRunAt) return timeUntil(s.state.nextRunAt);
    const floor = floorOf(s);
    if (floor) return t("home.stats.potOf", { pot: formatUsd(s.state.potUsd ?? 0), floor: formatUsd(floor) });
    return s.schedule.mode === "per_deposit" ? t("home.brief.onDeposit") : formatUsd(s.state.potUsd ?? 0);
  };
}

/**
 * The strategies in brief, for a Home without the Strategies block: the first few in the order that matters (see
 * orderStrategies), a status dot, the name and one muted value. The full list with switches is the Strategies block.
 */
export function StatusStrategies({ strategies }: { strategies: Strategy[] }) {
  const t = useT();
  const next = useNext();
  return (
    <section aria-labelledby="home-status-strategies" className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <div className="flex items-center justify-between gap-3">
        <h3 id="home-status-strategies" className="text-sm text-muted-foreground">
          {t("nav.strategies")}
        </h3>
        <Link
          to="/strategies"
          className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {t("home.brief.all")}
          <ArrowRightIcon className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
      <ul className="flex flex-col">
        {strategies.slice(0, SHOWN).map((s) => (
          <li key={s.id} className="flex min-h-9 items-center gap-3 text-sm">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", s.enabled ? "bg-success" : "ring-1 ring-foreground/30 ring-inset")} />
            <span className="min-w-0 flex-1 truncate font-medium" title={s.name}>
              {s.name}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{next(s)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
