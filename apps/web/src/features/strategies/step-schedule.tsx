import type { ReactNode } from "react";
import type { Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { InfoHint } from "@/components/common/hint";
import { useNow } from "@/hooks/use-market";
import { useT } from "@/lib/i18n";
import { toCalendar } from "./calendar-draft";
import { previewRun } from "./run-time";
import { CalendarFields } from "./step-calendar";
import { type DraftErrors, scheduleOf, type StrategyDraft } from "./strategy-draft";
import { UsdField } from "./step-fields";
import { describedBy, SettingRow } from "./strategy-ui";
import { WEEKDAY_IDS } from "./strategy-words";

interface Props {
  /** The saved strategy: a time that passed since its last buy is due at once. */
  strategy?: Strategy | undefined;
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

const MODE_COPY = {
  per_deposit: "strategies.scheduleForm.copyPerDeposit",
  interval: "strategies.scheduleForm.copyInterval",
  calendar: "strategies.scheduleForm.copyInterval",
  threshold: "strategies.scheduleForm.copyThreshold",
} as const;

/** The next run in the viewer's time and the schedule's, or that one is due; beside it `children`, the way to the other form. */
function NextRun({ strategy, draft, children }: Pick<Props, "strategy" | "draft"> & { children: ReactNode }) {
  const t = useT();
  const now = useNow();
  const run = previewRun(scheduleOf(draft), now, strategy?.enabled ? (strategy.state.lastBatchAt ?? strategy.createdAt) : null);
  const when = run && (run.zone ? t("strategies.calendar.nextIn", { when: run.when, zone: run.zone }) : t("strategies.calendar.next", { when: run.when }));
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
      <p className="text-muted-foreground tabular-nums">{run?.due ? `${t("strategies.calendar.due")} ${when}` : when}</p>
      {children}
    </div>
  );
}

/** When the pot is spent. */
export function ScheduleFields({ strategy, draft, errors, onChange }: Props) {
  const t = useT();
  const calendar = draft.scheduleMode === "calendar";
  return (
    <>
      <SettingRow
        label={<span id="schedule-label">{t("strategies.scheduleForm.spend")}</span>}
        labelExtra={<InfoHint term="pot" />}
        help={t(MODE_COPY[draft.scheduleMode])}
        layout="stack"
      >
        <SegmentedControl
          value={calendar ? "interval" : draft.scheduleMode}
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
          <NextRun strategy={strategy} draft={draft}>
            {draft.every !== "hour" && (
              <Button type="button" variant="link" className="h-auto p-0" onClick={() => onChange(toCalendar(draft))}>
                {t("strategies.calendar.more")}
              </Button>
            )}
          </NextRun>
        </>
      )}
      {calendar && (
        <>
          <CalendarFields draft={draft} errors={errors} onChange={onChange} />
          <NextRun strategy={strategy} draft={draft}>
            <Button type="button" variant="link" className="h-auto p-0" onClick={() => onChange({ scheduleMode: "interval" })}>
              {t("strategies.calendar.less")}
            </Button>
          </NextRun>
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
