import { PlusIcon, XIcon } from "lucide-react";
import { MAX_RUN_TIMES } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/lib/i18n";
import { anotherTime } from "./calendar-draft";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { describedBy, SettingRow } from "./strategy-ui";
import { WEEKDAY_IDS } from "./strategy-words";
import { TimeZonePicker } from "./time-zone-picker";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0] as const;
const MONTH_DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));

/** Several days or times, every Nth day or week, days of the month, a time zone. */
export function CalendarFields({ draft, errors, onChange }: Props) {
  const t = useT();
  const steps = draft.calEvery !== "month";
  const counted = steps && Number(draft.calEveryN) > 1;
  return (
    <>
      <SettingRow id="s-cal-n" label={t("strategies.scheduleForm.every")} error={errors.calEveryN}>
        <div className="flex gap-2">
          {steps && (
            <Input
              id="s-cal-n"
              inputMode="numeric"
              value={draft.calEveryN}
              onChange={(e) => onChange({ calEveryN: e.target.value.replace(/\D/g, ""), calAnchor: draft.calAnchor || new Date().toISOString().slice(0, 10) })}
              aria-invalid={Boolean(errors.calEveryN)}
              aria-describedby={describedBy("s-cal-n", Boolean(errors.calEveryN), false)}
              className="w-16 shrink-0 text-center tabular-nums"
            />
          )}
          <Select value={draft.calEvery} onValueChange={(v) => onChange({ calEvery: v as StrategyDraft["calEvery"] })}>
            <SelectTrigger id={steps ? "s-cal-every" : "s-cal-n"} className="min-w-0 flex-1" aria-label={t("strategies.calendar.unit")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {(["day", "week", "month"] as const).map((unit) => (
                  <SelectItem key={unit} value={unit}>
                    {t(`strategies.period.${unit}`)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </SettingRow>

      {draft.calEvery === "week" && (
        <SettingRow label={<span id="s-cal-weekdays-label">{t("strategies.calendar.days")}</span>} error={errors.calWeekdays} layout="stack">
          <ToggleGroup
            type="multiple"
            variant="outline"
            spacing={1}
            aria-labelledby="s-cal-weekdays-label"
            value={draft.calWeekdays}
            onValueChange={(calWeekdays) => onChange({ calWeekdays })}
            className="grid w-full grid-cols-7"
          >
            {MONDAY_FIRST.map((d) => (
              <ToggleGroupItem key={d} value={String(d)} aria-label={t(`strategies.weekday.${WEEKDAY_IDS[d]}`)} className="min-w-0 px-0 font-normal">
                {t(`strategies.weekdayShort.${WEEKDAY_IDS[d]}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingRow>
      )}

      {draft.calEvery === "month" && (
        <SettingRow
          label={<span id="s-cal-month-days-label">{t("strategies.calendar.days")}</span>}
          help={t("strategies.calendar.monthHelp")}
          error={errors.calMonthDays}
          layout="stack"
        >
          <ToggleGroup
            type="multiple"
            size="sm"
            spacing={1}
            aria-labelledby="s-cal-month-days-label"
            value={draft.calMonthDays}
            onValueChange={(calMonthDays) => onChange({ calMonthDays })}
            className="grid w-full max-w-80 grid-cols-7"
          >
            {MONTH_DAYS.map((d) => (
              <ToggleGroupItem key={d} value={d} className="min-w-0 px-0 font-normal tabular-nums">
                {d}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingRow>
      )}

      {counted && (
        <SettingRow
          id="s-cal-anchor"
          label={t("strategies.calendar.countedFrom")}
          help={t(draft.calEvery === "week" ? "strategies.calendar.anchorWeek" : "strategies.calendar.anchorDay")}
          error={errors.calAnchor}
        >
          <Input
            id="s-cal-anchor"
            type="date"
            value={draft.calAnchor}
            onChange={(e) => onChange({ calAnchor: e.target.value })}
            aria-invalid={Boolean(errors.calAnchor)}
            aria-describedby={describedBy("s-cal-anchor", Boolean(errors.calAnchor), true)}
            className="tabular-nums"
          />
        </SettingRow>
      )}

      <TimesField draft={draft} errors={errors} onChange={onChange} />

      <SettingRow id="s-cal-zone" label={t("strategies.calendar.zone")} error={errors.calZone}>
        <TimeZonePicker id="s-cal-zone" value={draft.calZone} onChange={(calZone) => onChange({ calZone })} />
      </SettingRow>
    </>
  );
}

/** The times of day, side by side: each can be changed or taken out, and one more added. */
function TimesField({ draft, errors, onChange }: Props) {
  const t = useT();
  const times = draft.calTimes;
  const error = errors.calTimes;
  return (
    <SettingRow id="s-cal-time-0" label={t("strategies.calendar.times")} error={error} layout="stack">
      <div className="flex flex-wrap items-center gap-2">
        {times.map((time, i) => (
          // The place is all that tells two rows apart: their values may be the same while one is typed.
          <div key={i} className="flex items-center">
            <Input
              id={`s-cal-time-${i}`}
              type="time"
              value={time}
              aria-label={t("strategies.calendar.timeN", { n: i + 1 })}
              onChange={(e) => onChange({ calTimes: times.map((x, j) => (j === i ? e.target.value : x)) })}
              aria-invalid={Boolean(error)}
              aria-describedby={describedBy("s-cal-time-0", Boolean(error), false)}
              className="w-36 tabular-nums"
            />
            {times.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("strategies.calendar.removeTime", { time })}
                onClick={() => onChange({ calTimes: times.filter((_, j) => j !== i) })}
              >
                <XIcon aria-hidden="true" />
              </Button>
            )}
          </div>
        ))}
        {times.length < MAX_RUN_TIMES && (
          <Button type="button" variant="ghost" onClick={() => onChange({ calTimes: [...times, anotherTime(times)] })}>
            <PlusIcon aria-hidden="true" />
            {t("strategies.calendar.addTime")}
          </Button>
        )}
      </div>
    </SettingRow>
  );
}
