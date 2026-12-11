import { useState, type FormEvent } from "react";
import { ArrowRightIcon, CheckIcon, CircleAlertIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { useVaultSetup } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PasswordStrength } from "./password-strength";

const MIN_LENGTH = 12;

/**
 * First step of the setup stepper: creates the vault. Only what keeps the owner safe is on the screen: the password,
 * its confirmation and the plain statement that it cannot be recovered, which has to be acknowledged. The vault query
 * flips to initialized afterwards and the stepper moves on.
 */
export function CreatePasswordForm() {
  const t = useT();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [seen, setSeen] = useState({ password: false, confirm: false });
  const [tried, setTried] = useState(false);
  const create = useVaultSetup("init");
  const long = password.length >= MIN_LENGTH;
  const match = confirm.length > 0 && confirm === password;
  // Messages wait until the owner has moved on from a field (or pressed Continue), so nothing is flagged while the first characters go in.
  const tooShort = (seen.password || tried) && !long;
  const mismatch = !match && ((confirm.length > 0 && (seen.confirm || confirm.length >= password.length)) || (tried && long));
  const missingAck = tried && !understood;
  const type = reveal ? "text" : "password";

  function submit(e: FormEvent) {
    e.preventDefault();
    if (create.isPending) return;
    if (long && match && understood) {
      create.mutate(password);
      return;
    }
    // Not ready: say what is missing and take the owner to the first thing to fix, instead of a button that just sits disabled.
    setTried(true);
    document.getElementById(!long ? "vault-password" : !match ? "vault-confirm" : "vault-understood")?.focus();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      <div className="flex flex-col gap-5">
        <Field data-invalid={tooShort || undefined} className="gap-1.5">
          <FieldLabel htmlFor="vault-password">{t("auth.vault.masterPassword")}</FieldLabel>
          <InputGroup className="h-11 rounded-xl has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/40">
            <InputGroupInput
              id="vault-password"
              type={type}
              autoComplete="new-password"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              placeholder={t("auth.vault.passwordPlaceholder", { min: MIN_LENGTH })}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onBlur={() => setSeen((s) => ({ ...s, password: true }))}
              aria-invalid={tooShort || undefined}
              aria-describedby="vault-password-note"
              className="h-full px-3.5 text-base"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-sm" aria-label={t("auth.vault.showPassword")} aria-pressed={reveal} onClick={() => setReveal((v) => !v)}>
                {reveal ? <EyeOffIcon /> : <EyeIcon />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <div id="vault-password-note" className="flex flex-col gap-1.5">
            <PasswordStrength password={password} />
            {tooShort && <FieldError className="text-[0.8125rem]">{t("auth.password.tooShort", { min: MIN_LENGTH })}</FieldError>}
          </div>
        </Field>

        <Field data-invalid={mismatch || undefined} className="gap-1.5">
          <FieldLabel htmlFor="vault-confirm">{t("auth.password.confirm")}</FieldLabel>
          <InputGroup className="h-11 rounded-xl has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/40">
            <InputGroupInput
              id="vault-confirm"
              type={type}
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="off"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onBlur={() => setSeen((s) => ({ ...s, confirm: true }))}
              aria-invalid={mismatch || undefined}
              aria-describedby={mismatch ? "vault-confirm-note" : undefined}
              className="h-full px-3.5 text-base"
            />
            {match && (
              <InputGroupAddon align="inline-end">
                <CheckIcon className="text-success" aria-hidden="true" />
              </InputGroupAddon>
            )}
          </InputGroup>
          {mismatch && (
            <FieldError id="vault-confirm-note" className="text-[0.8125rem]">
              {t("auth.password.mismatch")}
            </FieldError>
          )}
        </Field>

        <label
          htmlFor="vault-understood"
          className={cn("flex cursor-pointer items-start gap-3 rounded-xl bg-warning-soft p-3.5 transition-shadow", missingAck && "ring-2 ring-destructive/50")}
        >
          <Checkbox
            id="vault-understood"
            className="mt-0.5"
            aria-invalid={missingAck || undefined}
            checked={understood}
            onCheckedChange={(v) => setUnderstood(v === true)}
          />
          <span className="flex flex-col gap-0.5 text-sm leading-snug">
            <span className="font-medium">{t("auth.vault.noRecovery")}</span>
            <span className="text-foreground/75">{t("auth.vault.noRecoveryHint")}</span>
          </span>
        </label>
      </div>

      {create.isError && (
        <p role="alert" className="flex items-start gap-1.5 text-[0.8125rem] leading-5 text-destructive">
          <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {create.error.message}
        </p>
      )}
      <Button type="submit" size="lg" className="h-11 w-full rounded-xl text-sm" disabled={create.isPending}>
        {create.isPending ? <Spinner data-icon="inline-start" /> : null}
        {t("common.continue")}
        {!create.isPending && <ArrowRightIcon data-icon="inline-end" />}
      </Button>
    </form>
  );
}
