import { CalendarClockIcon, FuelIcon, PiggyBankIcon, TimerIcon, ZapIcon, type LucideIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import {
  detectFee,
  detectTiming,
  FEE_ORDER,
  feeBlurb,
  feeLabel,
  feePatch,
  TIMING_ORDER,
  timingBlurb,
  timingLabel,
  timingPatch,
  type FeeId,
  type TimingId,
} from "./speed-presets";
import { Step } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { FeeGauge } from "./strategy-glance";
import { ChoiceCards, type IconComponent } from "./strategy-ui";

interface Props {
  draft: StrategyDraft;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

const TIMING_ICON: Record<TimingId, LucideIcon> = { deposit: ZapIcon, daily: CalendarClockIcon, pot: PiggyBankIcon };
/** The fee levels drawn as the same rising bars the strategy cards use. */
const FEE_ICON: Record<FeeId, IconComponent> = {
  economy: ({ className }) => <FeeGauge level="economy" className={className} />,
  standard: ({ className }) => <FeeGauge level="standard" className={className} />,
  fast: ({ className }) => <FeeGauge level="fast" className={className} />,
};

/** When to buy and how much gas to pay: two separate choices. Fine-tuning lives in Advanced settings. */
export function StepSpeed({ draft, onChange }: Props) {
  const t = useT();
  const timing = detectTiming(draft);
  const fee = detectFee(draft);
  return (
    <>
      <Step id={sectionId("timing")} title={t("strategies.timing.label")} icon={TimerIcon}>
        <ChoiceCards
          value={timing === "custom" ? "" : timing}
          onValueChange={(id: TimingId) => onChange(timingPatch(id))}
          label={t("strategies.timing.label")}
          choices={TIMING_ORDER.map((id) => ({ value: id, icon: TIMING_ICON[id], label: timingLabel(id), hint: timingBlurb(id) }))}
        />
        {timing === "custom" && <p className="text-sm text-muted-foreground">{t("strategies.timing.customNote")}</p>}
      </Step>
      <Step id={sectionId("fee")} title={t("strategies.fee.label")} icon={FuelIcon}>
        <ChoiceCards
          value={fee === "custom" ? "" : fee}
          onValueChange={(id: FeeId) => onChange(feePatch(id))}
          label={t("strategies.fee.label")}
          choices={FEE_ORDER.map((id) => ({ value: id, icon: FEE_ICON[id], label: feeLabel(id), hint: feeBlurb(id) }))}
        />
        {fee === "custom" && <p className="text-sm text-muted-foreground">{t("strategies.timing.customNote")}</p>}
      </Step>
    </>
  );
}
