import { type KeyBounds, REMOTE_MAX_DAYS } from "@diversify/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDate, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { ApiKeyScope } from "@/lib/types";
import { type BoundsDraft, type BoundsErrors, boundsFor, isExpired } from "./key-bounds-model";

interface Props {
  /** Tells apart the ids of two forms on one page. */
  id: string;
  scope: ApiKeyScope;
  value: BoundsDraft;
  errors: BoundsErrors;
  onChange: (patch: Partial<BoundsDraft>) => void;
}

/** What one key is held to beside its access: its strategies, its own daily limits and its last day. Everything empty: no bounds. */
export function KeyBoundsFields({ id, scope, value, errors, onChange }: Props) {
  const t = useT();
  const shown = boundsFor(scope);
  return (
    <div className="flex flex-col gap-5">
      {shown.strategies && <StrategiesField id={id} value={value.strategies} onChange={(strategies) => onChange({ strategies })} />}
      <div className="grid gap-5 sm:grid-cols-2">
        {shown.buy && (
          <UsdField id={`${id}-buy`} label={t("settings.keys.ownBuy")} value={value.buy} error={errors.buy} onChange={(buy) => onChange({ buy })} />
        )}
        {shown.send && (
          <UsdField id={`${id}-send`} label={t("settings.keys.ownSend")} value={value.send} error={errors.send} onChange={(send) => onChange({ send })} />
        )}
        <Field data-invalid={errors.lastDay ? true : undefined}>
          <FieldLabel htmlFor={`${id}-until`}>{t("settings.keys.lastDay")}</FieldLabel>
          <Input
            id={`${id}-until`}
            type="date"
            size="lg"
            value={value.lastDay}
            onChange={(e) => onChange({ lastDay: e.target.value })}
            aria-invalid={Boolean(errors.lastDay)}
            className="tabular-nums"
          />
          {errors.lastDay && (
            <FieldError>
              {errors.lastDay === "missing" ? t("settings.keys.lastDayNeeded", { days: REMOTE_MAX_DAYS }) : t("settings.keys.lastDayPast")}
            </FieldError>
          )}
        </Field>
      </div>
    </div>
  );
}

function StrategiesField({ id, value, onChange }: { id: string; value: string[] | null; onChange: (v: string[] | null) => void }) {
  const t = useT();
  const strategies = useStrategies().data ?? [];
  return (
    <Field>
      <FieldLabel id={`${id}-strategies`}>{t("settings.keys.strategies")}</FieldLabel>
      <SegmentedControl
        aria-labelledby={`${id}-strategies`}
        value={value === null ? "all" : "chosen"}
        onValueChange={(v) => onChange(v === "all" ? null : [])}
        width="full"
        className="sm:w-fit"
      >
        <SegmentedControlItem value="all">{t("settings.keys.strategiesAll")}</SegmentedControlItem>
        <SegmentedControlItem value="chosen">{t("settings.keys.strategiesChosen")}</SegmentedControlItem>
      </SegmentedControl>
      {value !== null && (
        <>
          {strategies.length > 0 && (
            <ul className="flex max-h-56 flex-col overflow-y-auto rounded-lg border px-3 py-1">
              {strategies.map((s) => (
                <li key={s.id} className="flex items-center gap-3 py-2">
                  <Checkbox
                    id={`${id}-${s.id}`}
                    checked={value.includes(s.id)}
                    onCheckedChange={(on) => onChange(on === true ? [...value, s.id] : value.filter((x) => x !== s.id))}
                  />
                  <label htmlFor={`${id}-${s.id}`} className="min-w-0 flex-1 cursor-pointer truncate text-sm">
                    {s.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <FieldDescription>{t("settings.keys.strategiesHelp")}</FieldDescription>
        </>
      )}
    </Field>
  );
}

function UsdField({
  id,
  label,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error: BoundsErrors["buy"];
  onChange: (v: string) => void;
}) {
  const t = useT();
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup size="lg">
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t("settings.keys.ownNone")}
          className="tabular-nums"
          aria-invalid={Boolean(error)}
        />
      </InputGroup>
      {error && <FieldError>{t(error === "missing" ? "settings.keys.limitNeeded" : "settings.keys.limitRange")}</FieldError>}
    </Field>
  );
}

/** The bounds of a key in one line of the list; nothing for a key without any. */
export function BoundsLine({ bounds, scope }: { bounds: KeyBounds; scope: ApiKeyScope }) {
  const t = useT();
  const shown = boundsFor(scope);
  const parts = [
    shown.strategies &&
      bounds.strategies &&
      (bounds.strategies.length === 0 ? t("settings.keys.boundOwnOnly") : t.plural("settings.keys.boundStrategies", bounds.strategies.length)),
    shown.buy && bounds.dailyBuyUsd !== null && t("settings.keys.boundBuy", { usd: formatUsd(bounds.dailyBuyUsd) }),
    shown.send && bounds.dailySendUsd !== null && t("settings.keys.boundSend", { usd: formatUsd(bounds.dailySendUsd) }),
    bounds.expiresAt && !isExpired(bounds) && t("settings.keys.boundUntil", { date: formatDate(bounds.expiresAt) }),
  ].filter(Boolean);
  if (isExpired(bounds)) return <span className="block text-xs text-danger">{t("settings.keys.expired", { date: formatDate(bounds.expiresAt) })}</span>;
  return parts.length === 0 ? null : <span className="block text-xs whitespace-normal text-muted-foreground">{parts.join(" · ")}</span>;
}
