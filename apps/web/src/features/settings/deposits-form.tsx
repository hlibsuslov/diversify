import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ArrowDownToLineIcon, CheckCheckIcon, MinusIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { CHAINS, SettingsPatch, type ChainKey, type Settings } from "@diversify/shared";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Hint } from "@/components/common/hint";
import { useUpdateSettings } from "@/hooks/use-settings";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey, type Translate } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import {
  AGE_UNITS,
  ageUnitFor,
  checkConfirmations,
  confirmationEstimate,
  confirmationRule,
  confirmationsForLevel,
  convertAge,
  durationParts,
  parseAge,
  solanaLevel,
  stepConfirmations,
  UNIT_SECONDS,
  type AgeInput,
  type DurationUnit,
  type SolanaLevel,
} from "./advanced-model";
import { ChainName } from "./number-field";
import { markSaved } from "./saved-marks";
import { focusFirstInvalid, SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection, SettingsSubhead } from "./settings-section";

const UNIT_NAME: Record<DurationUnit, MessageKey> = {
  second: "settings.advancedForm.unitNames.second",
  minute: "settings.advancedForm.unitNames.minute",
  hour: "settings.advancedForm.unitNames.hour",
  day: "settings.advancedForm.unitNames.day",
};
const UNIT_COUNT: Record<DurationUnit, MessageKey> = {
  second: "settings.advancedForm.units.second",
  minute: "settings.advancedForm.units.minute",
  hour: "settings.advancedForm.units.hour",
  day: "settings.advancedForm.units.day",
};

/** A whole number of seconds in words, every non-zero part kept: "1 day 1 second", "2 minutes 24 seconds". */
export function formatDuration(t: Translate, seconds: number): string {
  return durationParts(seconds)
    .map((p) => t.plural(UNIT_COUNT[p.unit], p.count))
    .join(" ");
}

interface FormState {
  age: { text: string; unit: DurationUnit };
  conf: Record<string, string>;
}

/** The chains the server keeps a confirmations number for, mainnets first. */
function chainKeysOf(s: Settings): ChainKey[] {
  const known = new Set(Object.keys(s.confirmations));
  const keys = ORDERED_CHAIN_KEYS.filter((k) => known.has(k));
  return keys.length > 0 ? keys : ORDERED_CHAIN_KEYS.filter((k) => !CHAINS[k].testnet);
}

function toForm(s: Settings, keys: ChainKey[]): FormState {
  const unit = ageUnitFor(s.maxDepositAgeSec);
  const conf: Record<string, string> = {};
  for (const k of keys) conf[k] = String(s.confirmations[k] ?? CHAINS[k].defaultConfirmations);
  return { age: { text: String(s.maxDepositAgeSec / UNIT_SECONDS[unit]), unit }, conf };
}

/** What the form would save, for the dirty check: a unit switch alone changes nothing. */
function comparable(f: FormState) {
  const age = parseAge(f.age.text, f.age.unit);
  return JSON.stringify([age.kind === "ok" ? age.seconds : `${f.age.text}|${f.age.unit}`, f.conf]);
}

const GROUPS: { key: "main" | "test" | "sim"; title: MessageKey; has: (k: ChainKey) => boolean }[] = [
  { key: "main", title: "settings.advancedForm.groupMain", has: (k) => !CHAINS[k].testnet },
  { key: "test", title: "settings.advancedForm.groupTest", has: (k) => CHAINS[k].testnet && k !== "mock" },
  { key: "sim", title: "settings.advancedForm.groupSim", has: (k) => k === "mock" },
];

/** Settings › Deposits: the deposit age limit and the confirmations per chain, saved together. */
export function DepositsForm({ settings, children }: { settings: Settings; children?: ReactNode }) {
  const t = useT();
  const keys = useMemo(() => chainKeysOf(settings), [settings]);
  const initial = useMemo(() => toForm(settings, keys), [settings, keys]);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSettings();
  const dirty = comparable(form) !== comparable(initial);
  const age = parseAge(form.age.text, form.age.unit);
  const setConf = (k: ChainKey, v: string) => setForm((f) => ({ ...f, conf: { ...f.conf, [k]: v } }));

  function save() {
    const found: Record<string, string> = {};
    if (age.kind !== "ok") found.age = ageError(t, age);
    const confirmations: Record<string, number> = {};
    for (const k of keys) {
      const check = checkConfirmations(k, form.conf[k] ?? "");
      if (check.kind === "ok") confirmations[k] = check.value;
      else
        found[`conf.${k}`] =
          check.kind === "range"
            ? t("settings.advancedForm.rangeError")
            : t("settings.advancedForm.replacedError", { chain: chainName(k), value: form.conf[k]?.trim() ?? "", fallback: check.fallback });
    }
    setErrors(found);
    if (Object.keys(found).length > 0 || age.kind !== "ok") return focusFirstInvalid();
    const parsed = SettingsPatch.safeParse({
      maxDepositAgeSec: age.seconds,
      confirmations: { ...settings.confirmations, ...confirmations },
    });
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: serverText(parsed.error.issues[0]?.message) });
    // mutateAsync: a save remounts this form with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    update.mutateAsync(parsed.data as Parameters<typeof update.mutate>[0]).then(
      () => {
        markSaved("deposits");
        toast.success(t("settings.form.saved"));
      },
      () => undefined,
    );
  }

  return (
    <>
      <SettingsSection id="deposits" icon={ArrowDownToLineIcon} title={t("settings.form.depositsTitle")} description={t("settings.form.depositsDesc")}>
        <SettingsGroup>
          <SettingsRow label={t("settings.form.ignoreOlder")} help={<AgeHelp age={age} saved={settings.maxDepositAgeSec} />} htmlFor="g-age" error={errors.age}>
            <AgeInputs value={form.age} invalid={Boolean(errors.age)} onChange={(next) => setForm((f) => ({ ...f, age: next }))} />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        id="confirmations"
        icon={CheckCheckIcon}
        title={<Hint term="confirmations">{t("settings.form.confirmationsTitle")}</Hint>}
        description={t("settings.form.confirmationsDesc")}
      >
        {GROUPS.map((g) => {
          const chains = keys.filter(g.has);
          if (chains.length === 0) return null;
          return (
            <Fragment key={g.key}>
              <SettingsSubhead>{t(g.title)}</SettingsSubhead>
              <SettingsGroup list>
                {chains.map((k) => (
                  <ConfirmationRow
                    key={k}
                    chain={k}
                    value={form.conf[k] ?? ""}
                    saved={settings.confirmations[k] ?? CHAINS[k].defaultConfirmations}
                    error={errors[`conf.${k}`]}
                    onChange={(v) => setConf(k, v)}
                  />
                ))}
              </SettingsGroup>
            </Fragment>
          );
        })}
      </SettingsSection>

      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        savedKey="deposits"
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      >
        {t("settings.advancedForm.appliesNow")}
      </SettingsSaveBar>
      {children}
    </>
  );
}

function ageError(t: Translate, age: Exclude<AgeInput, { kind: "ok" }>): string {
  switch (age.kind) {
    case "empty":
      return t("settings.advancedForm.ageEmpty");
    case "notWhole":
      return t("settings.advancedForm.ageNotWhole");
    case "belowMin":
      return t("settings.advancedForm.ageBelowMin");
    case "tooLarge":
      return t("settings.advancedForm.ageTooLarge");
    default: {
      const never: never = age;
      return never;
    }
  }
}

/** The row help, then the typed period in words and in the seconds that are saved, and the saved value once it differs. */
function AgeHelp({ age, saved }: { age: AgeInput; saved: number }) {
  const t = useT();
  return (
    <>
      <p>{t("settings.form.ignoreHelp")}</p>
      {age.kind === "ok" && (
        <p className="text-foreground tabular-nums" data-testid="age-readout">
          {t("settings.advancedForm.ageEquals", {
            period: formatDuration(t, age.seconds),
            seconds: t.plural("settings.advancedForm.units.second", age.seconds),
          })}
        </p>
      )}
      {(age.kind !== "ok" || age.seconds !== saved) && <p>{t("settings.advancedForm.savedValue", { value: formatDuration(t, saved) })}</p>}
    </>
  );
}

/** A whole number and its unit. Switching the unit converts the number exactly; a unit that can't hold the period exactly is off. */
function AgeInputs({
  value,
  invalid,
  onChange,
}: {
  value: { text: string; unit: DurationUnit };
  invalid: boolean;
  onChange: (next: { text: string; unit: DurationUnit }) => void;
}) {
  const t = useT();
  return (
    <div className="flex w-full gap-2 sm:w-auto">
      <InputGroup size="lg" className="min-w-0 flex-1 sm:w-24 sm:flex-none">
        <InputGroupInput
          id="g-age"
          inputMode="numeric"
          autoComplete="off"
          value={value.text}
          onChange={(e) => onChange({ ...value, text: e.target.value })}
          className="tabular-nums"
          aria-invalid={invalid}
        />
      </InputGroup>
      <Select
        value={value.unit}
        onValueChange={(unit) => {
          const text = convertAge(value.text, value.unit, unit as DurationUnit);
          if (text !== null) onChange({ text, unit: unit as DurationUnit });
        }}
      >
        <SelectTrigger size="lg" className="w-30 shrink-0" aria-label={t("settings.advancedForm.ageUnit")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {AGE_UNITS.map((u) => (
              <SelectItem key={u} value={u} disabled={u !== value.unit && convertAge(value.text, value.unit, u) === null}>
                {t(UNIT_NAME[u])}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function ConfirmationRow({
  chain,
  value,
  saved,
  error,
  onChange,
}: {
  chain: ChainKey;
  value: string;
  saved: number;
  error: string | undefined;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const rule = confirmationRule(chain);
  const name = chainName(chain);
  if (rule === "instant") {
    return (
      <SettingsRow as="li" inline label={<ChainName chain={chain} />} help={t("settings.advancedForm.simulatorHelp")}>
        <span className="text-sm font-medium">{t("settings.advancedForm.simulatorValue")}</span>
      </SettingsRow>
    );
  }
  const check = checkConfirmations(chain, value);
  const n = check.kind === "ok" ? check.value : Number.NaN;
  const changed = check.kind !== "ok" || check.value !== saved;
  if (rule === "commitment") {
    const level = solanaLevel(Number.isNaN(n) ? saved : n);
    return (
      <SettingsRow
        as="li"
        label={<ChainName chain={chain} />}
        help={
          <>
            <EstimateLine chain={chain} value={n} />
            {changed && solanaLevel(saved) !== level && <p>{t("settings.advancedForm.savedValue", { value: t(LEVEL_NAME[solanaLevel(saved)]) })}</p>}
          </>
        }
        error={error}
      >
        <SegmentedControl
          aria-label={t("settings.advancedForm.levelFor", { chain: name })}
          value={level}
          onValueChange={(v) => onChange(String(confirmationsForLevel(Number.isNaN(n) ? saved : n, v as SolanaLevel)))}
          width="full"
          className="sm:w-fit"
        >
          {(["confirmed", "finalized"] as const).map((l) => (
            <SegmentedControlItem key={l} value={l}>
              {t(LEVEL_NAME[l])}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </SettingsRow>
    );
  }
  return (
    <SettingsRow
      as="li"
      label={<ChainName chain={chain} />}
      htmlFor={`conf-${chain}`}
      help={
        <>
          <EstimateLine chain={chain} value={n} />
          {changed && <p>{t("settings.advancedForm.savedValue", { value: t.plural("settings.advancedForm.confirmationsCount", saved) })}</p>}
        </>
      }
      error={error}
    >
      <ConfirmationsStepper chain={chain} value={value} invalid={Boolean(error)} onChange={onChange} />
    </SettingsRow>
  );
}

const LEVEL_NAME: Record<SolanaLevel, MessageKey> = {
  confirmed: "settings.advancedForm.levelConfirmed",
  finalized: "settings.advancedForm.levelFinalized",
};

/** The predicted wait for the typed number, as an estimate; nothing made up for a network without a known block time. */
function EstimateLine({ chain, value }: { chain: ChainKey; value: number }) {
  const t = useT();
  const id = `estimate-${chain}`;
  // A number that can't be saved gets its error under the row instead of an estimate.
  if (!Number.isInteger(value)) return null;
  const estimate = confirmationEstimate(chain, value);
  if (confirmationRule(chain) === "commitment" && estimate.kind === "seconds") {
    const level = solanaLevel(value);
    return (
      <p id={id} data-testid={id}>
        {t(level === "finalized" ? "settings.advancedForm.finalizedHelp" : "settings.advancedForm.confirmedHelp", {
          time: formatDuration(t, estimate.seconds),
        })}
      </p>
    );
  }
  switch (estimate.kind) {
    case "seconds":
      return (
        <p id={id} data-testid={id} className="tabular-nums">
          {t("settings.advancedForm.estimate", { time: formatDuration(t, estimate.seconds) })}
        </p>
      );
    case "underSecond":
      return (
        <p id={id} data-testid={id}>
          {t("settings.advancedForm.estimateUnderSecond")}
        </p>
      );
    case "inBlock":
      return (
        <p id={id} data-testid={id} className="flex items-start gap-1.5 font-medium text-warning">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("settings.advancedForm.inBlock")}
        </p>
      );
    case "instant":
    case "unknown":
      return (
        <p id={id} data-testid={id}>
          {t("settings.advancedForm.noEstimate")}
        </p>
      );
    default: {
      const never: never = estimate;
      return never;
    }
  }
}

/** − number confirmations +: exact typing, or one step at a time with the buttons or the arrow keys, inside 0–200. */
function ConfirmationsStepper({ chain, value, invalid, onChange }: { chain: ChainKey; value: string; invalid: boolean; onChange: (v: string) => void }) {
  const t = useT();
  const name = chainName(chain);
  const check = checkConfirmations(chain, value);
  const count = check.kind === "ok" ? check.value : Number(value.trim());
  // The buttons stay enabled at the ends (a disabled one greys out the whole field); a step past 0 or 200 is clamped.
  const step = (delta: 1 | -1) => onChange(stepConfirmations(chain, value, delta));
  return (
    <InputGroup size="lg" className="w-full sm:w-56">
      <InputGroupAddon align="inline-start">
        <InputGroupButton size="icon-sm" aria-label={t("settings.advancedForm.fewer", { chain: name })} onClick={() => step(-1)}>
          <MinusIcon />
        </InputGroupButton>
      </InputGroupAddon>
      <InputGroupInput
        id={`conf-${chain}`}
        aria-label={t("settings.form.confirmationsFor", { chain: name })}
        aria-describedby={`estimate-${chain}`}
        inputMode="numeric"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          step(e.key === "ArrowUp" ? 1 : -1);
        }}
        className="text-right tabular-nums"
        aria-invalid={invalid}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>{t.plural("settings.advancedForm.confirmationsUnit", Number.isFinite(count) ? count : 0)}</InputGroupText>
        <InputGroupButton size="icon-sm" aria-label={t("settings.advancedForm.more", { chain: name })} onClick={() => step(1)}>
          <PlusIcon />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
