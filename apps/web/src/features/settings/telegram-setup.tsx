import { useState, type FormEvent } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { TelegramSetup, type TelegramStatus } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useSetupTelegram } from "@/hooks/use-telegram";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { SettingsPanel } from "./settings-section";

/**
 * The bot's token and who may bind it: the first setup, or another bot in place of `current`. The token is write-only and
 * leaves the form when it is sent or dropped.
 */
export function SetupForm({ current, onDone, onCancel }: { current?: TelegramStatus; onDone: () => void; onCancel?: () => void }) {
  const t = useT();
  const setup = useSetupTelegram();
  const [botToken, setBotToken] = useState("");
  const [owner, setOwner] = useState(current?.ownerUsername ?? "");
  const [errors, setErrors] = useState<{ botToken?: string; ownerUsername?: string; form?: string }>({});
  const [confirming, setConfirming] = useState<Omit<TelegramSetup, "password"> | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = TelegramSetup.omit({ password: true }).safeParse({ botToken: botToken.trim(), ownerUsername: owner.trim() });
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) next[issue.path[0] === "botToken" ? "botToken" : "ownerUsername"] = serverText(issue.message);
      setErrors(next);
      return;
    }
    setErrors({});
    setConfirming(parsed.data);
  }

  async function connect(password: string) {
    if (!confirming) return;
    try {
      await setup.mutateAsync({ ...confirming, password });
      onDone();
    } catch (err) {
      // About the password: said in the dialog, which stays open. Anything else is about the bot.
      if (err instanceof ApiError && (err.code === "wrong_password" || err.code === "too_many_attempts")) throw err;
      setErrors({ form: err instanceof Error ? err.message : t("settings.telegram.connectFailed") });
    } finally {
      setup.reset();
    }
    // The bot's token was used: it does not stay in the page, whatever the answer was.
    setBotToken("");
  }

  function cancel() {
    setBotToken("");
    onCancel?.();
  }

  return (
    <SettingsPanel>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate autoComplete="off">
        {current && <p className="text-sm text-muted-foreground">{t("settings.telegram.replaceNote")}</p>}
        <FieldGroup className="gap-4 sm:grid sm:grid-cols-2 sm:items-start">
          <Field data-invalid={Boolean(errors.botToken) || undefined}>
            <FieldLabel htmlFor="tg-token">{t("settings.telegram.botToken")}</FieldLabel>
            <Input
              id="tg-token"
              type="password"
              size="xl"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              className="font-mono"
              // Opened with "Change": the field to fill is where the keyboard goes.
              autoFocus={Boolean(current)}
              aria-invalid={Boolean(errors.botToken)}
              placeholder="123456789:AA..."
            />
            {errors.botToken ? <FieldError>{errors.botToken}</FieldError> : <FieldDescription>{t("settings.telegram.tokenHelp")}</FieldDescription>}
          </Field>
          <Field data-invalid={Boolean(errors.ownerUsername) || undefined}>
            <FieldLabel htmlFor="tg-owner">{t("settings.telegram.username")}</FieldLabel>
            <UsernameInput id="tg-owner" value={owner} onChange={setOwner} invalid={Boolean(errors.ownerUsername)} />
            {errors.ownerUsername ? (
              <FieldError>{errors.ownerUsername}</FieldError>
            ) : (
              <FieldDescription>{t("settings.telegram.usernameHelp")}</FieldDescription>
            )}
          </Field>
        </FieldGroup>
        {errors.form && (
          <Alert variant="danger" aria-live="assertive" icon={<TriangleAlertIcon />}>
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="lg" disabled={!botToken.trim() || !owner.trim()}>
            {t("settings.telegram.connect")}
          </Button>
          {onCancel && (
            <Button type="button" size="lg" variant="ghost" onClick={cancel}>
              {t("settings.telegram.keepCurrent")}
            </Button>
          )}
        </div>
      </form>
      <MasterPasswordDialog
        open={confirming !== null}
        title={t("settings.telegram.connect")}
        description={t("settings.telegram.passwordWhy")}
        action={t("settings.telegram.connect")}
        onConfirm={connect}
        onClose={() => setConfirming(null)}
      />
    </SettingsPanel>
  );
}

/** A Telegram username field: the "@" is shown, not typed; the value is the bare name the API stores. */
export function UsernameInput({
  id,
  value,
  onChange,
  invalid,
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  autoFocus?: boolean;
}) {
  return (
    <InputGroup size="xl">
      <InputGroupAddon aria-hidden="true">@</InputGroupAddon>
      <InputGroupInput
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/^@+/, ""))}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        autoFocus={autoFocus}
        aria-invalid={invalid}
        placeholder="yourname"
      />
    </InputGroup>
  );
}
