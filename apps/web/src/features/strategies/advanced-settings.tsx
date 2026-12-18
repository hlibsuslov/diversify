import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { detectFee, FEE_ORDER, feeBlurb, feeLabel, feePatch, type FeeId } from "./speed-presets";
import { SettingRow } from "./strategy-ui";

/** The network fee level: the gas each buy pays. Picking one also sets its fee limit and slippage unless those were tuned. */
export function FeeLevelField({ draft, onChange }: { draft: StrategyDraft; onChange: (patch: Partial<StrategyDraft>) => void }) {
  const t = useT();
  const tuned = detectFee(draft) === "custom";
  return (
    <SettingRow label={<span id="fee-level-label">{t("strategies.fee.label")}</span>} help={feeBlurb(draft.feeLevel)} layout="stack">
      <SegmentedControl
        role="radiogroup"
        aria-labelledby="fee-level-label"
        value={draft.feeLevel}
        onValueChange={(id) => onChange(tuned ? { feeLevel: id as FeeId } : feePatch(id as FeeId))}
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
