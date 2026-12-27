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
  /** The level can still be changed: the fields it doesn't have stay in place, off, so nothing moves when it does. */
  reserve?: boolean;
  /** A key for the internet: a limit and a last day can't be left empty. */
  remote?: boolean;
}

/** What one key is held to beside its access: its strategies, its own daily limits and its last day. */
export function KeyBoundsFields({ id, scope, value, errors, onChange, reserve = false, remote = false }: Props) {
  const t = useT();
  const means = boundsFor(scope);
  const usd = (field: "buy" | "send") => (
    <UsdField
      id={`${id}-${field}`}
      label={t(field === "buy" ? "settings.keys.ownBuy" : "settings.keys.ownSend")}
      value={means[field] ? value[field] : ""}
      error={means[field] ? errors[field] : undefined}
      off={!means[field]}
      remote={remote}
      onChange={(next) => onChange({ [field]: next })}
    />
  );
  return (
    <div className="flex flex-col gap-4">
      {(reserve || means.strategies) && (
        <StrategiesField id={id} off={!means.strategies} value={value.strategies} onChange={(strategies) => onChange({ strategies })} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {(reserve || means.buy) && usd("buy")}
        {(reserve || means.send) && usd("send")}
        <Field data-invalid={errors.lastDay ? true : undefined} className="gap-1.5">
          <FieldLabel htmlFor={`${id}-until`}>{t("settings.keys.lastDay")}</FieldLabel>
          <Input
            id={`${id}-until`}
            type="date"
            size="xl"
            value={value.lastDay}
            onChange={(e) => onChange({ lastDay: e.target.value })}
            aria-invalid={Boolean(errors.lastDay)}
            aria-describedby={`${id}-until-note`}
            className="tabular-nums"
          />
          <div id={`${id}-until-note`}>
            {errors.lastDay ? (
              <FieldError>
                {errors.lastDay === "missing" ? t("settings.keys.lastDayNeeded", { days: REMOTE_MAX_DAYS }) : t("settings.keys.lastDayPast")}
              </FieldError>
            ) : (
              <FieldDescription>{remote ? t("settings.keys.lastDayWithin", { days: REMOTE_MAX_DAYS }) : t("settings.keys.lastDayEmpty")}</FieldDescription>
            )}
          </div>
        </Field>
      </div>
    </div>
  );
}

function StrategiesField({ id, off, value, onChange }: { id: string; off: boolean; value: string[] | null; onChange: (v: string[] | null) => void }) {
  const t = useT();
  const strategies = useStrategies().data ?? [];
  return (
    <Field className="gap-1.5">
      <FieldLabel id={`${id}-strategies`}>{t("settings.keys.strategies")}</FieldLabel>
      <SegmentedControl
        aria-labelledby={`${id}-strategies`}
        value={value === null ? "all" : "chosen"}
        onValueChange={(v) => onChange(v === "all" ? null : [])}
        disabled={off}
        size="xl"
        width="full"
        className="sm:w-fit"
      >
        <SegmentedControlItem value="all">{t("settings.keys.strategiesAll")}</SegmentedControlItem>
        <SegmentedControlItem value="chosen">{t("settings.keys.strategiesChosen")}</SegmentedControlItem>
      </SegmentedControl>
      {value !== null && strategies.length > 0 && (
        <ul className="flex max-h-44 flex-col overflow-y-auto rounded-lg border px-3 py-1">
          {strategies.map((s) => (
            <li key={s.id} className="flex items-center gap-3">
              <Checkbox
                id={`${id}-${s.id}`}
                disabled={off}
                checked={value.includes(s.id)}
                onCheckedChange={(on) => onChange(on === true ? [...value, s.id] : value.filter((x) => x !== s.id))}
              />
              <label htmlFor={`${id}-${s.id}`} className="min-w-0 flex-1 cursor-pointer truncate py-2 text-sm pointer-coarse:py-3">
                {s.name}
              </label>
            </li>
          ))}
        </ul>
      )}
      <FieldDescription>{t(value === null ? "settings.keys.strategiesEvery" : "settings.keys.strategiesHelp")}</FieldDescription>
    </Field>
  );
}

function UsdField({
  id,
  label,
  value,
  error,
  off,
  remote,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error: BoundsErrors["buy"];
  off: boolean;
  remote: boolean;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const empty = remote ? "settings.keys.required" : "settings.keys.emptyShared";
  return (
    <Field data-invalid={error ? true : undefined} data-disabled={off || undefined} className="gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup size="xl">
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          inputMode="decimal"
          value={value}
          disabled={off}
          onChange={(e) => onChange(e.target.value)}
          className="tabular-nums"
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-note`}
        />
      </InputGroup>
      <div id={`${id}-note`}>
        {error ? (
          <FieldError>{t(error === "missing" ? "settings.keys.limitNeeded" : "settings.keys.limitRange")}</FieldError>
        ) : (
          <FieldDescription>{t(off ? "settings.keys.notAtLevel" : empty)}</FieldDescription>
        )}
      </div>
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
