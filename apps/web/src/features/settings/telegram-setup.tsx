import { useState, type FormEvent } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { TelegramSetup } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useSetupTelegram } from "@/hooks/use-telegram";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { SettingsPanel } from "./settings-section";
import { OwnerField, TokenField } from "./telegram-inputs";

/** The bot's token and who may bind it. The token is write-only and leaves the form when it is sent. */
export function SetupForm() {
  const t = useT();
  const setup = useSetupTelegram();
  const [botToken, setBotToken] = useState("");
  const [owner, setOwner] = useState("");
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

  return (
    <SettingsPanel>
      <form onSubmit={submit} className="flex max-w-md flex-col gap-4" noValidate autoComplete="off">
        <div className="flex flex-col gap-3">
          <TokenField value={botToken} onChange={setBotToken} error={errors.botToken} />
          <OwnerField
            id="tg-owner"
            label={t("settings.telegram.accountField")}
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
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={!botToken.trim() || !owner.trim()}>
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
