import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { InfoHint } from "@/components/common/hint";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { UsdField } from "./step-fields";
import { describedBy, SettingRow } from "./strategy-ui";
import { WEEKDAY_IDS } from "./strategy-words";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

const MODE_COPY = {
  per_deposit: "strategies.scheduleForm.copyPerDeposit",
  interval: "strategies.scheduleForm.copyInterval",
  threshold: "strategies.scheduleForm.copyThreshold",
} as const;

/** When the pot is spent. */
export function ScheduleFields({ draft, errors, onChange }: Props) {
  const t = useT();
  return (
    <>
      <SettingRow
        label={<span id="schedule-label">{t("strategies.scheduleForm.spend")}</span>}
        labelExtra={<InfoHint term="pot" />}
        help={t(MODE_COPY[draft.scheduleMode])}
        layout="stack"
      >
        <SegmentedControl
          value={draft.scheduleMode}
          onValueChange={(v) => onChange({ scheduleMode: v as StrategyDraft["scheduleMode"] })}
          aria-labelledby="schedule-label"
          width="full"
        >
          <SegmentedControlItem value="per_deposit">{t("strategies.scheduleForm.eachDeposit")}</SegmentedControlItem>
          <SegmentedControlItem value="interval">{t("strategies.scheduleForm.onClock")}</SegmentedControlItem>
          <SegmentedControlItem value="threshold">{t("strategies.scheduleForm.atAmount")}</SegmentedControlItem>
        </SegmentedControl>
      </SettingRow>

      {draft.scheduleMode === "interval" && (
        <>
          <SettingRow id="s-every" label={t("strategies.scheduleForm.every")}>
            <Select value={draft.every} onValueChange={(every) => onChange({ every: every as StrategyDraft["every"] })}>
              <SelectTrigger id="s-every" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="hour">{t("strategies.period.hour")}</SelectItem>
                  <SelectItem value="day">{t("strategies.period.day")}</SelectItem>
                  <SelectItem value="week">{t("strategies.period.week")}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingRow>
          {draft.every === "week" && (
            <SettingRow id="s-weekday" label={t("strategies.scheduleForm.on")}>
              <Select value={draft.weekday} onValueChange={(weekday) => onChange({ weekday })}>
                <SelectTrigger id="s-weekday" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {WEEKDAY_IDS.map((w, i) => (
                      <SelectItem key={w} value={String(i)}>
                        {t(`strategies.weekday.${w}`)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </SettingRow>
          )}
          {draft.every !== "hour" && (
            <SettingRow id="s-at" label={t("strategies.scheduleForm.atUtc")} error={errors.atUtc}>
              <Input
                id="s-at"
                type="time"
                value={draft.atUtc}
                onChange={(e) => onChange({ atUtc: e.target.value })}
                aria-invalid={Boolean(errors.atUtc)}
                aria-describedby={describedBy("s-at", Boolean(errors.atUtc), false)}
                className="tabular-nums"
              />
            </SettingRow>
          )}
        </>
      )}
      {draft.scheduleMode === "threshold" && (
        <UsdField
          id="s-threshold"
          label={t("strategies.scheduleForm.potReaches")}
          help={t("strategies.help.potReaches")}
          value={draft.thresholdUsd}
          error={errors.thresholdUsd}
          placeholder="25"
          onChange={(thresholdUsd) => onChange({ thresholdUsd })}
        />
      )}
    </>
  );
}
