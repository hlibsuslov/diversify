import { useMemo, useState } from "react";
import { FuelIcon } from "lucide-react";
import { toast } from "sonner";
import { CHAINS, formatUnits, parseUnits, SettingsPatch, type ChainKey, type Settings } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { Hint, InfoHint } from "@/components/common/hint";
import { useUpdateSettings } from "@/hooks/use-settings";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { ChainName, NumberInput } from "./number-field";
import { markSaved } from "./saved-marks";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

interface FormState {
  gas: Record<string, string>;
  enabled: boolean;
  multiple: string;
}

/** The chains the server keeps a gas reserve for, mainnets first. */
function chainKeysOf(s: Settings): ChainKey[] {
  const known = new Set(Object.keys(s.gasReserve));
  const keys = ORDERED_CHAIN_KEYS.filter((k) => known.has(k));
  return keys.length > 0 ? keys : ORDERED_CHAIN_KEYS.filter((k) => !CHAINS[k].testnet);
}

const reserveText = (s: Settings, k: ChainKey) =>
  formatUnits(s.gasReserve[k] ?? CHAINS[k].defaultGasReserve, CHAINS[k].nativeDecimals, CHAINS[k].nativeDecimals).replace(/,/g, "");

function toForm(s: Settings, keys: ChainKey[]): FormState {
  return { gas: Object.fromEntries(keys.map((k) => [k, reserveText(s, k)])), enabled: s.gasTopUp.enabled, multiple: String(s.gasTopUp.refillMultiple) };
}

/**
 * The native coin kept for network fees on each chain and the automatic refill, saved together and apart from the spending
 * limits (apply model 3): one PATCH with `gasReserve` and `gasTopUp`, checked first as a whole. The refill switch is part of
 * the group: it changes nothing until Save.
 */
export function GasCard({ settings }: { settings: Settings }) {
  const t = useT();
  const keys = useMemo(() => chainKeysOf(settings), [settings]);
  const initial = useMemo(() => toForm(settings, keys), [settings, keys]);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSettings();
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));
  const was = (now: string, before: string, unit: string) => (now === before ? undefined : t("settings.shell.save.was", { value: `${before} ${unit}` }));

  function save() {
    const found: Record<string, string> = {};
    const gasReserve: Record<string, string> = {};
    for (const k of keys) {
      try {
        const reserve = parseUnits(normalizeDecimal(form.gas[k] ?? ""), CHAINS[k].nativeDecimals);
        if (reserve <= 0n) found[`gas.${k}`] = t("settings.form.aboveZero");
        gasReserve[k] = reserve.toString();
      } catch {
        found[`gas.${k}`] = t("settings.form.invalidAmount");
      }
    }
    const multiple = Number(form.multiple);
    if (!Number.isFinite(multiple) || multiple < 1 || multiple > 10) found.gasMultiple = t("settings.form.oneToTen");
    setErrors(found);
    if (Object.keys(found).length > 0) return focusFirstInvalid();
    const parsed = SettingsPatch.safeParse({
      gasReserve: { ...settings.gasReserve, ...gasReserve },
      gasTopUp: { enabled: form.enabled, refillMultiple: multiple },
    });
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: serverText(parsed.error.issues[0]?.message) });
    // mutateAsync: a save remounts this card with the server state, and mutate's own callbacks would be dropped with it.
    update.mutateAsync(parsed.data as Parameters<typeof update.mutate>[0]).then(
      () => {
        markSaved("gas");
        toast.success(t("settings.form.saved"));
      },
      () => undefined,
    );
  }

  return (
    <SettingsSection
      id="gas"
      icon={FuelIcon}
      title={<Hint term="gasReserve">{t("settings.form.gasReserve")}</Hint>}
      description={t("settings.form.gasReserveDesc")}
    >
      <SettingsGroup list>
        {keys.map((k) => (
          <SettingsRow
            as="li"
            inline
            key={k}
            label={<ChainName chain={k} />}
            error={errors[`gas.${k}`]}
            was={was(form.gas[k] ?? "", initial.gas[k] ?? "", CHAINS[k].nativeSymbol)}
          >
            <NumberInput
              id={`gas-${k}`}
              label={t("settings.form.gasReserveFor", { chain: chainName(k) })}
              mode="decimal"
              value={form.gas[k] ?? ""}
              invalid={Boolean(errors[`gas.${k}`])}
              suffix={CHAINS[k].nativeSymbol}
              onChange={(v) => patch({ gas: { ...form.gas, [k]: v } })}
            />
          </SettingsRow>
        ))}
        <SettingsRow
          as="li"
          inline
          htmlFor="gas-topup"
          label={
            <>
              {t("settings.form.refill")} <InfoHint term="gasTopUp" />
            </>
          }
          help={t("settings.form.refillHelp")}
          was={
            form.enabled === initial.enabled
              ? undefined
              : t("settings.shell.save.was", { value: t(initial.enabled ? "settings.shell.save.on" : "settings.shell.save.off") })
          }
        >
          <Switch id="gas-topup" checked={form.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
        </SettingsRow>
        {form.enabled && (
          <SettingsRow
            as="li"
            inline
            htmlFor="gas-multiple"
            label={t("settings.form.refillUpTo")}
            help={t("settings.form.refillUpToHelp")}
            error={errors.gasMultiple}
            was={was(form.multiple, initial.multiple, t("settings.form.timesReserve"))}
          >
            <NumberInput
              id="gas-multiple"
              mode="decimal"
              value={form.multiple}
              invalid={Boolean(errors.gasMultiple)}
              suffix={t("settings.form.timesReserve")}
              onChange={(multiple) => patch({ multiple })}
            />
          </SettingsRow>
        )}
      </SettingsGroup>
      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        scope={t("settings.form.gasReserve")}
        savedKey="gas"
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      />
    </SettingsSection>
  );
}
