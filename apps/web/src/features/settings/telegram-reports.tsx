import { useState } from "react";
import { BellRingIcon, InfoIcon } from "lucide-react";
import type { TelegramStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { usePatchTelegram } from "@/hooks/use-telegram";
import { useT, type MessageKey } from "@/lib/i18n";
import { countReports, deliveryOf, isSummaryTime, REPORT_GROUPS, type Delivery, type ReportEvent } from "./notifications-model";
import { RowStatus, trackRow } from "./row-status";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

const DELIVERY: Record<Exclude<Delivery, "off">, MessageKey> = {
  delivering: "settings.reports.delivering",
  notBound: "settings.reports.notBound",
  failing: "settings.reports.failing",
};

/**
 * What the bot reports, grouped the way money moves. Switches apply at once (apply model 1: safe and reversible) and move
 * when the server has saved them; the summary time is typed, so it is saved with the bar. The section says whether the
 * choices are actually being delivered, and they are kept while they are not.
 */
export function TelegramReports({ status }: { status: TelegramStatus }) {
  const t = useT();
  const { on, total } = countReports(status.notifications);
  const delivery = deliveryOf(status);

  return (
    <SettingsSection
      id="reports"
      icon={BellRingIcon}
      title={t("settings.telegram.sendWhen")}
      badge={<Badge variant="neutral">{t("settings.integrations.reportsOn", { on, total })}</Badge>}
      description={delivery !== "off" && t(DELIVERY[delivery])}
    >
      {REPORT_GROUPS.map((group) => (
        <div key={group.id} className="flex flex-col gap-2">
          <h3 id={`reports-${group.id}`} className="px-0.5 text-sm font-medium">
            {t(group.label)}
          </h3>
          {group.id === "summary" ? (
            <SummaryGroup status={status} events={group.events} />
          ) : (
            <SettingsGroup list>
              {group.events.map((ev) => (
                <ReportRow key={ev.key} status={status} event={ev} />
              ))}
            </SettingsGroup>
          )}
        </div>
      ))}
      <p className="flex items-start gap-2 px-0.5 text-sm text-muted-foreground">
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {t("settings.reports.alwaysSent")}
      </p>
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

function ReportRow({ status, event }: { status: TelegramStatus; event: ReportEvent }) {
  const t = useT();
  return (
    <SettingsRow as="li" inline htmlFor={`tg-${event.key}`} label={t(event.label)} help={t(event.hint)}>
      <ReportSwitch status={status} event={event} />
    </SettingsRow>
  );
}

/** The daily summary: on or off at once; its time is edited, checked and saved with the bar (or dropped). */
function SummaryGroup({ status, events }: { status: TelegramStatus; events: readonly ReportEvent[] }) {
  const t = useT();
  const patch = usePatchTelegram();
  const saved = status.notifications.dailySummaryAtUtc;
  // null: not edited, so the field follows the saved value.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const time = draft ?? saved;
  const dirty = draft !== null && draft !== saved;

  function save() {
    if (!isSummaryTime(time)) {
      setError(t("settings.reports.invalidTime"));
      focusFirstInvalid();
      return;
    }
    setError(null);
    patch.mutate({ notifications: { dailySummaryAtUtc: time } }, { onSuccess: () => setDraft(null) });
  }

  return (
    <>
      <SettingsGroup list>
        {events.map((event) => (
          <SettingsRow as="li" key={event.key} htmlFor={`tg-${event.key}`} label={t(event.label)} help={t(event.hint)} error={error ?? undefined}>
            <label htmlFor="tg-summary-time" className="sr-only">
              {t("settings.telegram.summaryTime")}
            </label>
            <Input
              id="tg-summary-time"
              type="time"
              size="lg"
              value={time}
              disabled={!status.notifications.dailySummary}
              aria-invalid={Boolean(error)}
              aria-describedby="tg-summary-time-unit"
              onChange={(e) => setDraft(e.target.value)}
              className="w-36 tabular-nums"
            />
            <span id="tg-summary-time-unit" className="text-sm text-muted-foreground">
              UTC
            </span>
            <ReportSwitch status={status} event={event} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsSaveBar
        dirty={dirty}
        pending={patch.isPending}
        scope={t("settings.reports.summaryTimeScope")}
        onSave={save}
        onDiscard={() => {
          setDraft(null);
          setError(null);
        }}
      >
        {t("settings.reports.summaryTimeHelp", { time })}
      </SettingsSaveBar>
    </>
  );
}
