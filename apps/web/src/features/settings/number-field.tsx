import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { ChainIcon } from "@/components/common/chain-icon";
import { chainName } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import type { ChainKey } from "@diversify/shared";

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
    <InputGroup size="lg" className="w-36 sm:w-44">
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

/** A USD limit: blank means none, and the placeholder says so. Money has one look in Settings: the amount, then USD. */
export function UsdInput({ id, value, invalid, onChange }: { id: string; value: string; invalid: boolean; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <InputGroup size="lg" className="w-36 sm:w-44">
      <InputGroupInput
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("settings.shell.short.noLimit")}
        className="tabular-nums"
        aria-invalid={invalid}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>USD</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}
