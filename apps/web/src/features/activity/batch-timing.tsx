import type { BatchTiming, StepTiming } from "@diversify/shared";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { formatDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The lines, in the order a buy goes through them; `part` lines are shares of what is above them, not added to the total. */
const LINES: { key: Exclude<keyof StepTiming, "total">; part?: boolean }[] = [
  { key: "handoff" },
  { key: "quote" },
  { key: "pacing", part: true },
  { key: "simulate" },
  { key: "sign" },
  { key: "send" },
  { key: "confirm" },
  { key: "tick" },
  { key: "retry" },
  { key: "other" },
  // Spread over the steps above (quotes, simulation, sending, asking the chain): shown after all of them.
  { key: "rpcWait", part: true },
];

/** Below a tenth of a second a line says nothing about where the time goes. */
const SHOWN_MS = 100;

/**
 * Where a batch's time went, folded under its buys: the median per buy, step by step (engine/step-timing.ts). How to read it:
 * docs/design/buy-speed.md.
 */
export function BatchTimingDetails({ timing }: { timing: BatchTiming }) {
  const t = useT();
  const buy = timing.buy;
  if (!buy) return null;
  const seconds = (ms: number) => t("activity.trace.timing.seconds", { n: formatDecimal(ms / 1000, 1) });
  const lines = LINES.filter((l) => buy[l.key] >= SHOWN_MS);
  return (
    <ExpandableDetails
      className="pt-1"
      summary={t("activity.trace.timing.summary", { total: seconds(buy.total) })}
      aside={<span className="text-xs tabular-nums">{t("activity.trace.timing.measured", { count: timing.buys })}</span>}
    >
      <dl className="flex flex-col gap-1 text-sm" data-testid="batch-timing">
        {lines.map((l) => (
          <Line key={l.key} label={t(`activity.trace.timing.${l.key}`)} value={seconds(buy[l.key])} part={l.part} />
        ))}
        {timing.forward && <Line label={t("activity.trace.timing.forward")} value={seconds(timing.forward.total)} />}
      </dl>
    </ExpandableDetails>
  );
}

function Line({ label, value, part = false }: { label: string; value: string; part?: boolean | undefined }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", part && "pl-3 text-xs text-muted-foreground")}>
      <dt className={cn("min-w-0", !part && "text-muted-foreground")}>{label}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}
