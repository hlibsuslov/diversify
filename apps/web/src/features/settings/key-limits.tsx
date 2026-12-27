import { useState } from "react";
import { GaugeIcon, LockKeyholeIcon } from "lucide-react";
import { toast } from "sonner";
import { useSetKeyLimit, useSettings } from "@/hooks/use-settings";
import { formatUsd, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { NumberInput } from "./number-field";
import { markSaved } from "./saved-marks";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

const MAX_USD = 1_000_000;

const LIMITS = {
  "key-sends": { label: "settings.keys.sendLimit", help: "settings.keys.sendLimitHelp", raise: "settings.keys.sendLimitRaiseDesc" },
  "key-buys": { label: "settings.keys.buyLimit", help: "settings.keys.buyLimitHelp", raise: "settings.keys.buyLimitRaiseDesc" },
} as const;

/** The most API keys may send, and may spend on buying, in 24 hours, all together (owner only). 0 stops them. Raising one takes the master password. */
export function KeyLimits() {
  const t = useT();
  const settings = useSettings().data;
  if (!settings) return null;
  const { keySends, keyBuys } = settings;
  // Remounted by a save, so the field starts from what the server now has.
  return (
    <SettingsSection id="key-limits" icon={GaugeIcon} title={t("settings.shell.keyLimits.title")} description={t("settings.shell.keyLimits.desc")}>
      <LimitForm key={`sends-${keySends.dailyUsd}`} limit="key-sends" saved={keySends.dailyUsd} />
      <LimitForm key={`buys-${keyBuys.dailyUsd}`} limit="key-buys" saved={keyBuys.dailyUsd} />
      <SettingsNote className="settings-flat py-3">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.shell.keyLimits.raise")}</span>
      </SettingsNote>
    </SettingsSection>
  );
}

function LimitForm({ limit, saved }: { limit: keyof typeof LIMITS; saved: number }) {
  const t = useT();
  const text = LIMITS[limit];
  const id = `${limit}-limit`;
  const [value, setValue] = useState(String(saved));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const dailyUsd = Number(normalizeDecimal(value));
  const raises = dailyUsd > saved && dailyUsd <= MAX_USD;
  const mutation = useSetKeyLimit(limit, { silent: raises });
  const send = async (password?: string) => {
    await mutation.mutateAsync({ dailyUsd, ...(password ? { password } : {}) });
    markSaved(limit);
    toast.success(t("settings.keys.limitSaved"));
  };

  function save() {
    if (value.trim() === "" || !(dailyUsd >= 0 && dailyUsd <= MAX_USD)) {
      setError(t("settings.keys.limitRange"));
      return focusFirstInvalid();
    }
    setError(undefined);
    if (raises) setConfirming(true);
    else void send().catch(() => undefined);
  }

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          field
          label={t(text.label)}
          help={t(text.help)}
          htmlFor={id}
          error={error}
          was={value === String(saved) ? undefined : t("settings.shell.save.was", { value: formatUsd(saved) })}
        >
          <NumberInput id={id} mode="decimal" value={value} invalid={Boolean(error)} suffix="USD" onChange={setValue} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsSaveBar
        dirty={value !== String(saved)}
        pending={mutation.isPending}
        scope={t(text.label)}
        savedKey={limit}
        onSave={save}
        onDiscard={() => {
          setValue(String(saved));
          setError(undefined);
        }}
      />
      <MasterPasswordDialog
        aboutMoney
        open={confirming}
        title={t("settings.keys.limitRaise", { usd: formatUsd(dailyUsd) })}
        description={t(text.raise)}
        action={t("settings.keys.limitRaiseAction")}
        onConfirm={send}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}
