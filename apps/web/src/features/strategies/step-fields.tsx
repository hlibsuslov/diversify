import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import type { ReactNode } from "react";
import { InfoHint } from "@/components/common/hint";
import type { GlossaryTerm } from "@/lib/glossary";
import { useT } from "@/lib/i18n";
import { describedBy, SettingRow } from "./strategy-ui";

interface FieldProps {
  id: string;
  label: string;
  value: string;
  error?: string | undefined;
  /** A glossary term shows as an info icon next to the label. */
  term?: GlossaryTerm;
  /** One line on what the setting does. */
  help?: ReactNode;
  placeholder?: string;
  onChange: (v: string) => void;
}

const extra = (term: GlossaryTerm | undefined) => (term ? <InfoHint term={term} /> : undefined);

/** Dollar amount; blank means no limit. */
export function UsdField({ id, label, term, help, value, error, placeholder, onChange }: FieldProps) {
  const t = useT();
  return (
    <SettingRow id={id} label={label} labelExtra={extra(term)} help={help} error={error}>
      <InputGroup>
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder ?? t("strategies.fields.noLimit")}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy(id, Boolean(error), Boolean(help))}
          autoComplete="off"
          className="tabular-nums"
        />
      </InputGroup>
    </SettingRow>
  );
}

export function PercentField({ id, label, term, help, value, error, placeholder, onChange }: FieldProps) {
  return (
    <SettingRow id={id} label={label} labelExtra={extra(term)} help={help} error={error}>
      <InputGroup>
        <InputGroupInput
          id={id}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy(id, Boolean(error), Boolean(help))}
          autoComplete="off"
          className="tabular-nums"
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>%</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </SettingRow>
  );
}

export function IntField({ id, label, term, help, value, error, placeholder, onChange }: FieldProps) {
  return (
    <SettingRow id={id} label={label} labelExtra={extra(term)} help={help} error={error}>
      <Input
        id={id}
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy(id, Boolean(error), Boolean(help))}
        autoComplete="off"
        className="tabular-nums"
      />
    </SettingRow>
  );
}
