import { useState, type FormEvent } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { TelegramSetup, type TelegramStatus } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useSetupTelegram } from "@/hooks/use-telegram";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { SettingsPanel } from "./settings-section";
import { OwnerField, TokenField } from "./telegram-inputs";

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
        <div className="grid gap-3 sm:grid-cols-2 sm:items-start">
          <TokenField value={botToken} onChange={setBotToken} error={errors.botToken} autoFocus={Boolean(current)} />
          <OwnerField
            id="tg-owner"
            label={t("settings.telegram.username")}
            value={owner}
            onChange={setOwner}
            note={t("settings.telegram.usernameHelp")}
            error={errors.ownerUsername}
          />
        </div>
        {errors.form && (
          <Alert variant="danger" aria-live="assertive" icon={<TriangleAlertIcon />}>
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onCancel && (
            <Button type="button" variant="ghost" className="mr-auto -ml-2 text-muted-foreground" onClick={cancel}>
              {t("settings.telegram.keepCurrent")}
            </Button>
          )}
          <Button type="submit" size="lg" disabled={!botToken.trim() || !owner.trim()}>
            {t("settings.telegram.connect")}
          </Button>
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
