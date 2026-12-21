import { useState } from "react";
import { toast } from "sonner";
import { useSetKeySends, useSettings } from "@/hooks/use-settings";
import { formatUsd, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { NumberInput } from "./settings-form";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar } from "./settings-section";

const MAX_USD = 1_000_000;

/** The most keys with Full access may send in 24 hours, all together (owner only). 0 stops them. Raising it takes the master password. */
export function KeySendLimit() {
  const saved = useSettings().data?.keySends.dailyUsd;
  // Remounted by a save, so the field starts from what the server now has.
  return saved === undefined ? null : <LimitForm key={saved} saved={saved} />;
}

function LimitForm({ saved }: { saved: number }) {
  const t = useT();
  const [value, setValue] = useState(String(saved));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const dailyUsd = Number(normalizeDecimal(value));
  const raises = dailyUsd > saved && dailyUsd <= MAX_USD;
  const mutation = useSetKeySends({ silent: raises });
  const send = async (password?: string) => {
    await mutation.mutateAsync({ dailyUsd, ...(password ? { password } : {}) });
    toast.success(t("settings.keys.sendLimitSaved"));
  };

  function save() {
    if (value.trim() === "" || !(dailyUsd >= 0 && dailyUsd <= MAX_USD)) {
      setError(t("settings.keys.sendLimitRange"));
      return focusFirstInvalid();
    }
    setError(undefined);
    if (raises) setConfirming(true);
    else void send().catch(() => undefined);
  }

  return (
    <div className="flex flex-col gap-3">
      <SettingsGroup>
        <SettingsRow label={t("settings.keys.sendLimit")} help={t("settings.keys.sendLimitHelp")} htmlFor="key-send-limit" error={error}>
          <NumberInput id="key-send-limit" mode="decimal" value={value} invalid={Boolean(error)} suffix="USD" onChange={setValue} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsSaveBar
        dirty={value !== String(saved)}
        pending={mutation.isPending}
        scope={t("settings.keys.sendLimit")}
        onSave={save}
        onDiscard={() => {
          setValue(String(saved));
          setError(undefined);
        }}
      />
      <MasterPasswordDialog
        open={confirming}
        title={t("settings.keys.sendLimitRaise", { usd: formatUsd(dailyUsd) })}
        description={t("settings.keys.sendLimitRaiseDesc")}
        action={t("settings.keys.sendLimitRaiseAction")}
        onConfirm={send}
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}
