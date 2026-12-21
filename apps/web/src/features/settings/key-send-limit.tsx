import { useState } from "react";
import { toast } from "sonner";
import { useSetKeySends, useSettings } from "@/hooks/use-settings";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { NumberInput } from "./settings-form";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar } from "./settings-section";

const MAX_USD = 1_000_000;

/** The most keys with Full access may send in 24 hours, all together (owner only). 0 stops them. */
export function KeySendLimit() {
  const saved = useSettings().data?.keySends.dailyUsd;
  // Remounted by a save, so the field starts from what the server now has.
  return saved === undefined ? null : <LimitForm key={saved} saved={saved} />;
}

function LimitForm({ saved }: { saved: number }) {
  const t = useT();
  const mutation = useSetKeySends();
  const [value, setValue] = useState(String(saved));
  const [error, setError] = useState<string>();

  function save() {
    const dailyUsd = Number(normalizeDecimal(value));
    if (value.trim() === "" || !(dailyUsd >= 0 && dailyUsd <= MAX_USD)) {
      setError(t("settings.keys.sendLimitRange"));
      return focusFirstInvalid();
    }
    setError(undefined);
    mutation.mutateAsync({ dailyUsd }).then(
      () => toast.success(t("settings.keys.sendLimitSaved")),
      () => undefined,
    );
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
    </div>
  );
}
