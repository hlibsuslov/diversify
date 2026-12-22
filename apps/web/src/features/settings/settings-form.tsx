import { normalizeDecimal } from "@/lib/format";
import { useMemo, useState } from "react";
import { FuelIcon, GaugeIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { CHAINS, formatUnits, parseUnits, SettingsPatch, type ChainKey, type Settings } from "@diversify/shared";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Switch } from "@/components/ui/switch";
import { ChainIcon } from "@/components/common/chain-icon";
import { Hint, InfoHint } from "@/components/common/hint";
import { useOverview } from "@/hooks/use-overview";
import { useUpdateSettings } from "@/hooks/use-settings";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";
import { usdLimitState, usdLimitValue } from "./settings-model";

interface FormState {
  globalMaxTradeUsd: string;
  globalDailyCapUsd: string;
  gas: Record<string, string>;
  gasTopUp: { enabled: boolean; multiple: string };
}

/** The chains the server keeps a gas reserve for, mainnets first. */
function chainKeysOf(s: Settings): ChainKey[] {
  const known = new Set(Object.keys(s.gasReserve));
  const keys = ORDERED_CHAIN_KEYS.filter((k) => known.has(k));
  return keys.length > 0 ? keys : ORDERED_CHAIN_KEYS.filter((k) => !CHAINS[k].testnet);
}

function toForm(s: Settings, keys: ChainKey[]): FormState {
  const gas: Record<string, string> = {};
  for (const k of keys) {
    const meta = CHAINS[k];
    gas[k] = formatUnits(s.gasReserve[k] ?? meta.defaultGasReserve, meta.nativeDecimals, meta.nativeDecimals).replace(/,/g, "");
  }
  return {
    globalMaxTradeUsd: s.globalMaxTradeUsd === null ? "" : String(s.globalMaxTradeUsd),
    globalDailyCapUsd: s.globalDailyCapUsd === null ? "" : String(s.globalDailyCapUsd),
    gas,
    gasTopUp: { enabled: s.gasTopUp.enabled, multiple: String(s.gasTopUp.refillMultiple) },
  };
}

/** Trading: the global spending limits and the gas reserves, saved together (Advanced has its own form, advanced-form.tsx). */
export function SettingsForm({ settings }: { settings: Settings }) {
  const t = useT();
  const keys = useMemo(() => chainKeysOf(settings), [settings]);
  const initial = useMemo(() => toForm(settings, keys), [settings, keys]);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSettings();
  // Who a saved change reaches: shown with the save bar of the limits and gas, never used to change a strategy.
  const running = useOverview().data?.counts.activeStrategies;
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));

  function save() {
    const found: Record<string, string> = {};
    const out: Record<string, unknown> = {};
    const maxTrade = usdLimitValue(form.globalMaxTradeUsd);
    const dailyCap = usdLimitValue(form.globalDailyCapUsd);
    if (maxTrade === "invalid") found.globalMaxTradeUsd = t("settings.form.blankOrMore");
    if (dailyCap === "invalid") found.globalDailyCapUsd = t("settings.form.blankOrMore");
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
    const multiple = Number(form.gasTopUp.multiple);
    if (!Number.isFinite(multiple) || multiple < 1 || multiple > 10) found.gasMultiple = t("settings.form.oneToTen");
    Object.assign(out, {
      globalMaxTradeUsd: maxTrade,
      globalDailyCapUsd: dailyCap,
      gasReserve: { ...settings.gasReserve, ...gasReserve },
      gasTopUp: { enabled: form.gasTopUp.enabled, refillMultiple: multiple },
    });
    setErrors(found);
    if (Object.keys(found).length > 0) return focusFirstInvalid();
    const parsed = SettingsPatch.safeParse(out);
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: serverText(parsed.error.issues[0]?.message) });
    // mutateAsync: a save remounts this form with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    update.mutateAsync(parsed.data as Parameters<typeof update.mutate>[0]).then(
      () => toast.success(t("settings.form.saved")),
      () => undefined,
    );
  }

  return (
    <>
      <SettingsSection id="limits" icon={GaugeIcon} title={t("settings.form.limitsTitle")} description={t("settings.form.limitsDesc")}>
        <SettingsGroup>
          <SettingsRow
            label={t("settings.form.maxSwap")}
            help={<LimitHelp text={t("settings.form.maxSwapHelp")} value={form.globalMaxTradeUsd} />}
            htmlFor="g-max-trade"
            error={errors.globalMaxTradeUsd}
          >
            <UsdInput
              id="g-max-trade"
              value={form.globalMaxTradeUsd}
              invalid={Boolean(errors.globalMaxTradeUsd)}
              onChange={(globalMaxTradeUsd) => patch({ globalMaxTradeUsd })}
            />
          </SettingsRow>
          <SettingsRow
            label={t("settings.form.dailyTotal")}
            help={<LimitHelp text={t("settings.form.dailyTotalHelp")} value={form.globalDailyCapUsd} />}
            htmlFor="g-daily"
            error={errors.globalDailyCapUsd}
          >
            <UsdInput
              id="g-daily"
              value={form.globalDailyCapUsd}
              invalid={Boolean(errors.globalDailyCapUsd)}
              onChange={(globalDailyCapUsd) => patch({ globalDailyCapUsd })}
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection
        id="gas"
        icon={FuelIcon}
        title={<Hint term="gasReserve">{t("settings.form.gasReserve")}</Hint>}
        description={t("settings.form.gasReserveDesc")}
      >
        <SettingsGroup list>
          {keys.map((k) => (
            <SettingsRow as="li" inline key={k} label={<ChainName chain={k} />} error={errors[`gas.${k}`]}>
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
          >
            <Switch id="gas-topup" checked={form.gasTopUp.enabled} onCheckedChange={(enabled) => patch({ gasTopUp: { ...form.gasTopUp, enabled } })} />
          </SettingsRow>
          {form.gasTopUp.enabled && (
            <SettingsRow
              as="li"
              inline
              htmlFor="gas-multiple"
              label={t("settings.form.refillUpTo")}
              help={t("settings.form.refillUpToHelp")}
              error={errors.gasMultiple}
            >
              <NumberInput
                id="gas-multiple"
                mode="decimal"
                value={form.gasTopUp.multiple}
                invalid={Boolean(errors.gasMultiple)}
                suffix={t("settings.form.timesReserve")}
                onChange={(multiple) => patch({ gasTopUp: { ...form.gasTopUp, multiple } })}
              />
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>
      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      >
        {running !== undefined ? t("settings.save.appliesToAll", { count: running }) : undefined}
      </SettingsSaveBar>
    </>
  );
}

export function ChainName({ chain }: { chain: ChainKey }) {
  return (
    <span className="flex items-center gap-2.5">
      <ChainIcon chain={chain} size={22} />
      {chainName(chain).replace(" (testnet)", "")}
    </span>
  );
}

/** A number with a unit on its right. The label is for screen readers; the row already names it. */
export function NumberInput({
  id,
  label,
  mode,
  value,
  invalid,
  suffix,
  onChange,
}: {
  id: string;
  label?: string;
  mode: "decimal" | "numeric";
  value: string;
  invalid: boolean;
  suffix: string;
  onChange: (v: string) => void;
}) {
  return (
    <InputGroup size="lg" className="w-32 sm:w-44">
      <InputGroupInput
        id={id}
        aria-label={label}
        inputMode={mode}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="tabular-nums"
        aria-invalid={invalid}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>{suffix}</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

function UsdInput({ id, value, invalid, onChange }: { id: string; value: string; invalid: boolean; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <InputGroup size="lg" className="w-full sm:w-56">
      <InputGroupAddon>
        <InputGroupText>$</InputGroupText>
      </InputGroupAddon>
      <InputGroupInput
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("strategies.fields.noLimit")}
        className="tabular-nums"
        aria-invalid={invalid}
      />
    </InputGroup>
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
