import { normalizeDecimal } from "@/lib/format";
import { useMemo, useState, type ReactNode } from "react";
import {
  ArrowDownToLineIcon,
  ChartCandlestickIcon,
  CheckCheckIcon,
  CoinsIcon,
  FuelIcon,
  GaugeIcon,
  ListIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { CHAINS, formatUnits, parseUnits, SettingsPatch, type ChainKey, type Settings } from "@diversify/shared";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Switch } from "@/components/ui/switch";
import { ChainIcon } from "@/components/common/chain-icon";
import { Hint, InfoHint } from "@/components/common/hint";
import { ServiceName } from "./service-name";
import { useOverview } from "@/hooks/use-overview";
import { useUpdateSettings } from "@/hooks/use-settings";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";
import { usdLimitState, usdLimitValue } from "./settings-model";

type MarketKey = keyof Settings["marketData"];

interface FormState {
  globalMaxTradeUsd: string;
  globalDailyCapUsd: string;
  maxDepositAgeSec: string;
  gas: Record<string, string>;
  conf: Record<string, string>;
  marketData: Settings["marketData"];
  gasTopUp: { enabled: boolean; multiple: string };
}

const MARKET_SOURCES: { key: MarketKey; label: MessageKey | null; name?: string; icon: LucideIcon; description: MessageKey }[] = [
  { key: "dexscreener", label: null, name: "DexScreener", icon: ChartCandlestickIcon, description: "settings.form.dexscreenerDesc" },
  { key: "tokenLists", label: "settings.form.tokenLists", icon: ListIcon, description: "settings.form.tokenListsDesc" },
  { key: "jupiterTokens", label: "settings.form.jupiter", icon: CoinsIcon, description: "settings.form.jupiterDesc" },
];

function chainKeysOf(s: Settings): ChainKey[] {
  const known = new Set([...Object.keys(s.gasReserve), ...Object.keys(s.confirmations)]);
  const keys = ORDERED_CHAIN_KEYS.filter((k) => known.has(k));
  return keys.length > 0 ? keys : ORDERED_CHAIN_KEYS.filter((k) => !CHAINS[k].testnet);
}

function toForm(s: Settings, keys: ChainKey[]): FormState {
  const gas: Record<string, string> = {};
  const conf: Record<string, string> = {};
  for (const k of keys) {
    const meta = CHAINS[k];
    gas[k] = formatUnits(s.gasReserve[k] ?? meta.defaultGasReserve, meta.nativeDecimals, meta.nativeDecimals).replace(/,/g, "");
    conf[k] = String(s.confirmations[k] ?? meta.defaultConfirmations);
  }
  return {
    globalMaxTradeUsd: s.globalMaxTradeUsd === null ? "" : String(s.globalMaxTradeUsd),
    globalDailyCapUsd: s.globalDailyCapUsd === null ? "" : String(s.globalDailyCapUsd),
    maxDepositAgeSec: String(s.maxDepositAgeSec),
    gas,
    conf,
    marketData: s.marketData,
    gasTopUp: { enabled: s.gasTopUp.enabled, multiple: String(s.gasTopUp.refillMultiple) },
  };
}

const slice = (f: FormState, part: "general" | "advanced") =>
  part === "general" ? { a: f.globalMaxTradeUsd, b: f.globalDailyCapUsd, c: f.gas, d: f.gasTopUp } : { a: f.maxDepositAgeSec, b: f.conf, c: f.marketData };

interface Props {
  settings: Settings;
  /** General: limits and gas. Advanced: deposit rules, confirmations, data sources. */
  part: "general" | "advanced";
  /** Extra sections shown after the form's own (for example test tools). */
  children?: ReactNode;
}

/** One settings form per section; each saves only its own fields. */
export function SettingsForm({ settings, part, children }: Props) {
  const t = useT();
  const keys = useMemo(() => chainKeysOf(settings), [settings]);
  const initial = useMemo(() => toForm(settings, keys), [settings, keys]);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSettings();
  // Who a saved change reaches: shown with the save bar of the limits and gas, never used to change a strategy.
  const running = useOverview().data?.counts.activeStrategies;
  const dirty = JSON.stringify(slice(form, part)) !== JSON.stringify(slice(initial, part));
  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));

  function save() {
    const found: Record<string, string> = {};
    const out: Record<string, unknown> = {};
    if (part === "general") {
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
    } else {
      const age = Number(form.maxDepositAgeSec);
      if (!Number.isInteger(age) || age < 60) found.maxDepositAgeSec = t("settings.form.seconds60");
      const confirmations: Record<string, number> = {};
      for (const k of keys) {
        const c = Number(form.conf[k]);
        if (!Number.isInteger(c) || c < 0 || c > 200) found[`conf.${k}`] = t("settings.form.zeroTo200");
        else confirmations[k] = c;
      }
      Object.assign(out, { maxDepositAgeSec: age, confirmations: { ...settings.confirmations, ...confirmations }, marketData: form.marketData });
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return focusFirstInvalid();
    const parsed = SettingsPatch.safeParse(out);
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: parsed.error.issues[0]?.message });
    // mutateAsync: a save remounts this form with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    update.mutateAsync(parsed.data as Parameters<typeof update.mutate>[0]).then(
      () => toast.success(t("settings.form.saved")),
      () => undefined,
    );
  }

  return (
    <>
      {part === "general" ? (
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
              <SettingsNote>{t("settings.form.limitsNote")}</SettingsNote>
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
        </>
      ) : (
        <>
          <SettingsSection icon={ArrowDownToLineIcon} title={t("settings.form.depositsTitle")} description={t("settings.form.depositsDesc")}>
            <SettingsGroup>
              <SettingsRow label={t("settings.form.ignoreOlder")} help={t("settings.form.ignoreHelp")} htmlFor="g-age" error={errors.maxDepositAgeSec}>
                <NumberInput
                  id="g-age"
                  mode="numeric"
                  value={form.maxDepositAgeSec}
                  invalid={Boolean(errors.maxDepositAgeSec)}
                  suffix={t("settings.form.seconds")}
                  wide
                  onChange={(maxDepositAgeSec) => patch({ maxDepositAgeSec })}
                />
              </SettingsRow>
            </SettingsGroup>
          </SettingsSection>
          <SettingsSection
            icon={CheckCheckIcon}
            title={<Hint term="confirmations">{t("settings.form.confirmationsTitle")}</Hint>}
            description={t("settings.form.confirmationsDesc")}
          >
            <SettingsGroup list>
              {keys.map((k) => (
                <SettingsRow as="li" inline key={k} label={<ChainName chain={k} />} error={errors[`conf.${k}`]}>
                  <NumberInput
                    id={`conf-${k}`}
                    label={t("settings.form.confirmationsFor", { chain: chainName(k) })}
                    mode="numeric"
                    value={form.conf[k] ?? ""}
                    invalid={Boolean(errors[`conf.${k}`])}
                    suffix={t("settings.form.confirmations")}
                    onChange={(v) => patch({ conf: { ...form.conf, [k]: v } })}
                  />
                </SettingsRow>
              ))}
            </SettingsGroup>
          </SettingsSection>
          <SettingsSection icon={TrendingUpIcon} title={t("settings.form.marketTitle")} description={t("settings.form.marketDesc")}>
            <SettingsGroup list>
              {MARKET_SOURCES.map((s) => (
                <SettingsRow
                  as="li"
                  inline
                  key={s.key}
                  htmlFor={`md-${s.key}`}
                  label={<ServiceName name={s.label ? t(s.label) : (s.name ?? s.key)} icon={s.icon} />}
                  help={t(s.description)}
                >
                  <Switch
                    id={`md-${s.key}`}
                    checked={form.marketData[s.key]}
                    onCheckedChange={(v) => patch({ marketData: { ...form.marketData, [s.key]: v } })}
                  />
                </SettingsRow>
              ))}
            </SettingsGroup>
          </SettingsSection>
        </>
      )}
      {children}
      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      >
        {part === "general" && running !== undefined ? t("settings.save.appliesToAll", { count: running }) : undefined}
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
  wide,
  onChange,
}: {
  id: string;
  label?: string;
  mode: "decimal" | "numeric";
  value: string;
  invalid: boolean;
  suffix: string;
  wide?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <InputGroup size="lg" className={wide ? "w-full sm:w-56" : "w-40 sm:w-44"}>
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
