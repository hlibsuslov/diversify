import type { ReactNode } from "react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Button } from "@/components/ui/button";
import { formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { scheduleSummary } from "./advanced-summary";
import type { StrategyDraft } from "./strategy-draft";
import { detectTiming, POT_USD, TIMING_ORDER, timingBlurb, timingPatch, type TimingId } from "./speed-presets";
import { Decision } from "./step-section";
import { sectionId } from "./strategy-form-nav";

interface Props {
  draft: StrategyDraft;
  onChange: (patch: Partial<StrategyDraft>) => void;
  /** Opens the schedule details, for a schedule none of the three choices matches. */
  onCustomize?: () => void;
  children?: ReactNode;
}

/** When the pot is spent: three short choices and one line on the chosen one. Other schedules are set in the details. */
export function StepTiming({ draft, onChange, onCustomize, children }: Props) {
  const t = useT();
  const timing = detectTiming(draft);
  const short = (id: TimingId) =>
    id === "pot" ? t("strategies.timing.short.pot", { amount: formatUsdWhole(Number(POT_USD)) }) : t(`strategies.timing.short.${id}`);
  return (
    <Decision id={sectionId("timing")} title={t("strategies.timing.label")}>
      <SegmentedControl
        role="radiogroup"
        aria-label={t("strategies.timing.label")}
        value={timing === "custom" ? "" : timing}
        onValueChange={(id) => onChange(timingPatch(id as TimingId))}
        className="w-full sm:w-fit"
      >
        {TIMING_ORDER.map((id) => (
          <SegmentedControlItem key={id} value={id} className="flex-auto px-2.5 sm:min-w-28 sm:flex-1 sm:px-3">
            {short(id)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {timing === "custom" ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <span>{t("strategies.timing.customLine", { schedule: scheduleSummary(draft) })}</span>
          {onCustomize && (
            <Button type="button" variant="link" className="h-auto p-0 text-sm" onClick={onCustomize}>
              {t("strategies.timing.change")}
            </Button>
          )}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">{timingBlurb(timing)}</p>
      )}
      {children}
    </Decision>
  );
}
