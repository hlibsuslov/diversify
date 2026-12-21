import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { FEE_ORDER, feeBlurb, feeLabel, type FeeId } from "./speed-presets";
import { SettingRow } from "./strategy-ui";

/** The network fee level: the gas each buy pays. The limits stay as they are: paying more gas is no reason to accept a worse price. */
export function FeeLevelField({ draft, onChange }: { draft: StrategyDraft; onChange: (patch: Partial<StrategyDraft>) => void }) {
  const t = useT();
  return (
    <SettingRow label={<span id="fee-level-label">{t("strategies.fee.label")}</span>} help={feeBlurb(draft.feeLevel)} layout="stack">
      <SegmentedControl
        role="radiogroup"
        aria-labelledby="fee-level-label"
        value={draft.feeLevel}
        onValueChange={(id) => onChange({ feeLevel: id as FeeId })}
        className="w-full sm:w-fit"
      >
        {FEE_ORDER.map((id) => (
          <SegmentedControlItem key={id} value={id} className="sm:min-w-24">
            {feeLabel(id)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </SettingRow>
  );
}
