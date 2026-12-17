import type { PolicyBuyMode, PricingPolicy, ReferenceCoverage } from "@diversify/shared";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useMarketClock } from "@/hooks/use-market";
import { nowOnSchedule, SCHEDULE, scheduleOf } from "./policy-schedule";

/** A pricing policy drawn as a strip of the trading day and the weekend (see policy-schedule.ts). */

export const FILL: Record<PolicyBuyMode, string> = {
  reference: "bg-primary",
  // Stripes: it buys, but at the DEX price (no share price to check against).
  dex: "bg-[repeating-linear-gradient(135deg,var(--color-primary)_0_3px,transparent_3px_6px)] opacity-70",
  waits: "bg-foreground/10",
};

/** What a policy does across a day and a weekend, as coloured parts of one strip (see policy-schedule.ts), with the market's "now". */
export function ScheduleStrip({ policy, coverage, marker }: { policy: PricingPolicy; coverage: ReferenceCoverage; marker: number }) {
  return (
    <span aria-hidden="true" className="relative flex h-2.5 w-full gap-0.5">
      {scheduleOf(policy, coverage).map((s) => (
        <span
          key={s.phase}
          data-phase={s.phase}
          data-mode={s.mode}
          style={{ flexGrow: s.width }}
          className={cn("h-full basis-0 first:rounded-l-full last:ml-1.5 last:rounded-r-full", s.phase === "closed" && "rounded-l-full", FILL[s.mode])}
        />
      ))}
      <span className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `calc(${(marker * 100).toFixed(2)}% - 1px)` }} />
    </span>
  );
}

/** The strip's scale and legend, once above the cards: the parts of the day, and what the fills mean. */
export function ScheduleKey({ className }: { className?: string }) {
  const t = useT();
  return (
    <div aria-hidden="true" className={cn("flex flex-col gap-1.5 px-3.5 text-[11px] leading-none text-muted-foreground", className)}>
      <span className="flex w-full gap-0.5">
        {SCHEDULE.map((s) => (
          <span key={s.phase} style={{ flexGrow: s.hours }} className="basis-0 truncate last:ml-1.5">
            {t(`strategies.stockPolicy.scale.${s.phase}`)}
          </span>
        ))}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {(["reference", "dex", "waits"] as const).map((mode) => (
          <span key={mode} className="flex items-center gap-1">
            <span className={cn("h-2 w-3.5 rounded-full", FILL[mode])} />
            {t(`strategies.stockPolicy.legend.${mode}`)}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span className="h-3 w-0.5 rounded-full bg-foreground" />
          {t("strategies.stockPolicy.legend.now")}
        </span>
      </span>
    </div>
  );
}

/** One policy's strip with its scale and legend, on its own (outside the cards): what a select's choice does across the day. */
export function PolicyStripPreview({ policy, className }: { policy: PricingPolicy; className?: string }) {
  const clock = useMarketClock();
  if (!clock.coverage) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <ScheduleStrip policy={policy} coverage={clock.coverage} marker={nowOnSchedule(clock.now)} />
      <ScheduleKey className="px-0" />
    </div>
  );
}
