import { useMemo, useState } from "react";
import { GaugeIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { SettingsPatch, type Settings } from "@diversify/shared";
import { useOverview } from "@/hooks/use-overview";
import { useUpdateSettings } from "@/hooks/use-settings";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { UsdInput } from "./number-field";
import { markSaved } from "./saved-marks";
import { usdLimitState, usdLimitValue } from "./settings-model";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

const FIELDS = [
  { key: "globalMaxTradeUsd", id: "g-max-trade", label: "settings.form.maxSwap", help: "settings.form.maxSwapHelp" },
  { key: "globalDailyCapUsd", id: "g-daily", label: "settings.form.dailyTotal", help: "settings.form.dailyTotalHelp" },
] as const;
type Key = (typeof FIELDS)[number]["key"];
type Form = Record<Key, string>;

const toForm = (s: Settings): Form => ({
  globalMaxTradeUsd: s.globalMaxTradeUsd === null ? "" : String(s.globalMaxTradeUsd),
  globalDailyCapUsd: s.globalDailyCapUsd === null ? "" : String(s.globalDailyCapUsd),
});

/**
 * The two global spending limits, saved together and apart from everything else on the page (apply model 3): one PATCH with
 * `globalMaxTradeUsd` and `globalDailyCapUsd`, checked first as a whole. A changed field says what it was. Nothing is sent on
 * typing; a value of 0 is said to stop every buy before it is saved.
 */
export function LimitsCard({ settings }: { settings: Settings }) {
  const t = useT();
  const initial = useMemo(() => toForm(settings), [settings]);
  const [form, setForm] = useState<Form>(initial);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const update = useUpdateSettings();
  // Who a saved change reaches: shown with the save foot, never used to change a strategy.
  const running = useOverview().data?.counts.activeStrategies;
  const dirty = FIELDS.some((f) => form[f.key] !== initial[f.key]);
  const was = (key: Key) =>
    form[key] === initial[key]
      ? undefined
      : settings[key] === null
        ? t("settings.shell.save.wasNone")
        : t("settings.shell.save.was", { value: formatUsd(settings[key]) });

  function save() {
    const found: Partial<Record<Key, string>> = {};
    const out: Partial<Record<Key, number | null>> = {};
    for (const f of FIELDS) {
      const value = usdLimitValue(form[f.key]);
      if (value === "invalid") found[f.key] = t("settings.form.blankOrMore");
      else out[f.key] = value;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return focusFirstInvalid();
    const parsed = SettingsPatch.safeParse(out);
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: serverText(parsed.error.issues[0]?.message) });
    // mutateAsync: a save remounts this card with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    update.mutateAsync(parsed.data as Parameters<typeof update.mutate>[0]).then(
      () => {
        markSaved("limits");
        toast.success(t("settings.form.saved"));
      },
      () => undefined,
    );
  }

  return (
    <SettingsSection id="limits" icon={GaugeIcon} title={t("settings.form.limitsTitle")} description={t("settings.form.limitsDesc")}>
      <SettingsGroup>
        {FIELDS.map((f) => (
          <SettingsRow
            field
            key={f.key}
            label={t(f.label)}
            help={<LimitHelp text={t(f.help)} value={form[f.key]} />}
            htmlFor={f.id}
            error={errors[f.key]}
            was={was(f.key)}
          >
            <UsdInput id={f.id} value={form[f.key]} invalid={Boolean(errors[f.key])} onChange={(v) => setForm((prev) => ({ ...prev, [f.key]: v }))} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        scope={t("settings.form.limitsTitle")}
        savedKey="limits"
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      >
        {running !== undefined ? t("settings.save.appliesToAll", { count: running }) : undefined}
      </SettingsSaveBar>
    </SettingsSection>
  );
}

/** The row help of a global limit, plus what the typed value means when it is not a plain amount: blank or 0. */
function LimitHelp({ text, value }: { text: string; value: string }) {
  const t = useT();
  const state = usdLimitState(value).kind;
  return (
    <>
      <p>{text}</p>
      {state === "none" && <p className="text-foreground">{t("settings.form.limitNone")}</p>}
      {state === "zero" && (
        <p className="flex items-center gap-1.5 font-medium text-warning">
          <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {t("settings.form.limitZero")}
        </p>
      )}
    </>
  );
}
