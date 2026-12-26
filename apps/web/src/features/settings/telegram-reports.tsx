import { useState } from "react";
import { BellRingIcon, InfoIcon } from "lucide-react";
import type { TelegramStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { usePatchTelegram } from "@/hooks/use-telegram";
import { useT, type MessageKey } from "@/lib/i18n";
import { countReports, deliveryOf, isSummaryTime, REPORTS, type Delivery, type ReportEvent } from "./notifications-model";
import { RowStatus, trackRow } from "./row-status";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

const UNDELIVERED = { notBound: "settings.reports.notBound", failing: "settings.reports.failing" } as const satisfies Partial<Record<Delivery, MessageKey>>;

/**
 * What the bot reports: one list, in the order money moves. Switches apply at once (apply model 1: safe and reversible) and
 * move when the server has saved them; the summary time is typed, so it is saved with the bar. The section speaks up only
 * while the choices are not being delivered; they are kept meanwhile.
 */
export function TelegramReports({ status }: { status: TelegramStatus }) {
  const t = useT();
  const { on, total } = countReports(status.notifications);
  const delivery = deliveryOf(status);
  const summary = useSummaryTime(status);

  return (
    <SettingsSection
      id="reports"
      icon={BellRingIcon}
      title={t("settings.telegram.sendWhen")}
      badge={<Badge variant="neutral">{t("settings.integrations.reportsOn", { on, total })}</Badge>}
      description={(delivery === "notBound" || delivery === "failing") && t(UNDELIVERED[delivery])}
    >
      <SettingsGroup list>
        {REPORTS.map((event) => (
          <SettingsRow
            as="li"
            key={event.key}
            inline
            className="py-3"
            htmlFor={`tg-${event.key}`}
            label={t(event.label)}
            help={event.key === "dailySummary" ? <SummaryHelp status={status} hint={t(event.hint)} summary={summary} /> : t(event.hint)}
            error={event.key === "dailySummary" ? (summary.error ?? undefined) : undefined}
          >
            <ReportSwitch status={status} event={event} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsSaveBar
        dirty={summary.dirty}
        pending={summary.pending}
        scope={t("settings.reports.summaryTimeScope")}
        onSave={summary.save}
        onDiscard={summary.discard}
      >
        {t("settings.reports.summaryTimeHelp", { time: summary.time })}
      </SettingsSaveBar>
      <SettingsNote className="settings-flat py-3">
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.reports.alwaysSent")}</span>
      </SettingsNote>
    </SettingsSection>
  );
}

/** One report switch with its own request, so two quick flips don't wait on each other. */
function ReportSwitch({ status, event }: { status: TelegramStatus; event: ReportEvent }) {
  const patch = usePatchTelegram();
  return (
    <span className="flex items-center gap-3">
      <RowStatus id={`tg-${event.key}`} />
      <Switch
        id={`tg-${event.key}`}
        checked={status.notifications[event.key]}
        aria-busy={patch.isPending || undefined}
        // Not disabled while saving, so keyboard focus stays on it; a second flip waits for the first answer instead.
        onCheckedChange={(v) =>
          !patch.isPending && void trackRow(`tg-${event.key}`, () => patch.mutateAsync({ notifications: { [event.key]: v } })).catch(() => undefined)
        }
      />
    </span>
  );
}

/** The time of the daily summary: edited, checked, then saved with the bar or dropped. */
function useSummaryTime(status: TelegramStatus) {
  const t = useT();
  const patch = usePatchTelegram();
  const saved = status.notifications.dailySummaryAtUtc;
  // null: not edited, so the field follows the saved value.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const time = draft ?? saved;

  function save() {
    if (!isSummaryTime(time)) {
      setError(t("settings.reports.invalidTime"));
      focusFirstInvalid();
      return;
    }
    setError(null);
    patch.mutate({ notifications: { dailySummaryAtUtc: time } }, { onSuccess: () => setDraft(null) });
  }
  function discard() {
    setDraft(null);
    setError(null);
  }
  return { time, error, dirty: draft !== null && draft !== saved, pending: patch.isPending, edit: setDraft, save, discard };
}

/** What the summary holds, and when it comes: beside it where there is room, under it on a phone. */
function SummaryHelp({ status, hint, summary }: { status: TelegramStatus; hint: string; summary: ReturnType<typeof useSummaryTime> }) {
  const t = useT();
  return (
    <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span>{hint}</span>
      <span className="flex items-center gap-2">
        <label htmlFor="tg-summary-time" className="sr-only">
          {t("settings.telegram.summaryTime")}
        </label>
        <Input
          id="tg-summary-time"
          type="time"
          value={summary.time}
          disabled={!status.notifications.dailySummary}
          aria-invalid={Boolean(summary.error)}
          aria-describedby="tg-summary-time-unit"
          onChange={(e) => summary.edit(e.target.value)}
          className="w-36 tabular-nums"
        />
        <span id="tg-summary-time-unit">UTC</span>
      </span>
    </span>
  );
}
