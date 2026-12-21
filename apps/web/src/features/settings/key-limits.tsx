import { useState } from "react";
import { toast } from "sonner";
import { useSetKeyLimit, useSettings } from "@/hooks/use-settings";
import { formatUsd, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { NumberInput } from "./settings-form";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar } from "./settings-section";

const MAX_USD = 1_000_000;

const LIMITS = {
  "key-sends": { label: "settings.keys.sendLimit", help: "settings.keys.sendLimitHelp", raise: "settings.keys.sendLimitRaiseDesc" },
  "key-buys": { label: "settings.keys.buyLimit", help: "settings.keys.buyLimitHelp", raise: "settings.keys.buyLimitRaiseDesc" },
} as const;

/** The most API keys may send, and may spend on buying, in 24 hours, all together (owner only). 0 stops them. Raising one takes the master password. */
export function KeyLimits() {
  const settings = useSettings().data;
  if (!settings) return null;
  const { keySends, keyBuys } = settings;
  // Remounted by a save, so the field starts from what the server now has.
  return (
    <>
      <LimitForm key={`sends-${keySends.dailyUsd}`} limit="key-sends" saved={keySends.dailyUsd} />
      <LimitForm key={`buys-${keyBuys.dailyUsd}`} limit="key-buys" saved={keyBuys.dailyUsd} />
    </>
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
    <div className="flex flex-col gap-3">
      <SettingsGroup>
        <SettingsRow label={t(text.label)} help={t(text.help)} htmlFor={id} error={error}>
          <NumberInput id={id} mode="decimal" value={value} invalid={Boolean(error)} suffix="USD" onChange={setValue} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsSaveBar
        dirty={value !== String(saved)}
        pending={mutation.isPending}
        scope={t(text.label)}
        onSave={save}
        onDiscard={() => {
          setValue(String(saved));
          setError(undefined);
        }}
      />
      <MasterPasswordDialog
        open={confirming}
        title={t("settings.keys.limitRaise", { usd: formatUsd(dailyUsd) })}
        description={t(text.raise)}
        action={t("settings.keys.limitRaiseAction")}
        onConfirm={send}
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}
