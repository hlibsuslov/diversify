import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { useT } from "@/lib/i18n";
import { VaultUsername } from "./auth-layout";

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** What is wrong with it, said under the field; the field gets the focus back with its text selected. */
  problem?: string | null;
  autoFocus?: boolean;
}

/** The master password of a confirmation: hidden unless asked for and again on submit, with one reserved line under it. */
export function PasswordField({ id, value, onChange, problem = null, autoFocus = false }: Props) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const [reveal, setReveal] = useState(false);
  const [caps, setCaps] = useState(false);

  useEffect(() => {
    const form = field.current?.form;
    const hide = () => setReveal(false);
    form?.addEventListener("submit", hide);
    return () => form?.removeEventListener("submit", hide);
  }, []);

  useEffect(() => {
    if (!problem) return;
    field.current?.focus();
    field.current?.select();
  }, [problem]);

  const watchCaps = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState("CapsLock"));

  return (
    <Field data-invalid={problem !== null || undefined} className="gap-1.5">
      <VaultUsername />
      <FieldLabel htmlFor={id}>{t("auth.vault.masterPassword")}</FieldLabel>
      <InputGroup size="xl">
        <InputGroupInput
          ref={field}
          id={id}
          name="password"
          type={reveal ? "text" : "password"}
          autoComplete="current-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={watchCaps}
          onKeyUp={watchCaps}
          onBlur={() => setCaps(false)}
          aria-invalid={problem !== null || undefined}
          aria-describedby={`${id}-note`}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-sm"
            className="pointer-coarse:size-11"
            aria-label={t("auth.vault.showPassword")}
            aria-pressed={reveal}
            onClick={() => setReveal((v) => !v)}
          >
            {reveal ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <div id={`${id}-note`} aria-live="polite" className="min-h-5">
        {problem ? <FieldError>{problem}</FieldError> : caps && <p className="text-sm text-warning">{t("auth.vault.capsLock")}</p>}
      </div>
    </Field>
  );
}
