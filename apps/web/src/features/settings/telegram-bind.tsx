import { useState, type FormEvent } from "react";
import { CheckIcon, ExternalLinkIcon, LinkIcon } from "lucide-react";
import { TelegramPatch, type TelegramStatus } from "@diversify/shared";
import { CopyButton } from "@/components/common/copy-button";
import { Mascot } from "@/components/common/mascot";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useTelegramBind, useTelegramLink } from "@/hooks/use-telegram";
import { formatClock } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { useUnsavedChanges } from "./leave-guard";
import { bareUsername, handle, recipientOf } from "./notifications-model";
import { SettingsPanel } from "./settings-section";
import { UsernameInput } from "./telegram-setup";

/** The master password, then a bind link for `username`. Everything that hands the bot to an account goes through here. */
function LinkDialog({
  status,
  username,
  open,
  onDone,
  onClose,
}: {
  status: TelegramStatus;
  username: string;
  open: boolean;
  onDone?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const link = useTelegramLink();
  return (
    <MasterPasswordDialog
      open={open}
      title={t("settings.telegram.linkTitle", { owner: handle(username) })}
      description={t("settings.telegram.passwordWhy")}
      action={t("settings.telegram.bindGetLink")}
      onConfirm={async (password) => {
        await link.mutateAsync({ password, ...(username !== status.ownerUsername && { ownerUsername: username }) });
        onDone?.();
      }}
      onClose={onClose}
    />
  );
}

/**
 * Whose account the reports go to. Naming another account and getting its link is one step: the name alone changes nothing
 * the owner can see, and the account bound now keeps the reports until the link is opened.
 */
export function AccountForm({ status, onDone }: { status: TelegramStatus; onDone: () => void }) {
  const t = useT();
  const current = status.ownerUsername ?? "";
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const next = bareUsername(value);
  const recipient = recipientOf(status, t);
  useUnsavedChanges(next !== current);

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = TelegramPatch.safeParse({ ownerUsername: next });
    if (!parsed.success) return setError(serverText(parsed.error.issues[0]?.message) ?? t("settings.telegram.invalidUsername"));
    setError(null);
    setConfirming(true);
  }

  return (
    <SettingsPanel>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field data-invalid={Boolean(error) || undefined} className="sm:max-w-sm">
          <FieldLabel htmlFor="tg-account">{t("settings.telegram.accountField")}</FieldLabel>
          <UsernameInput id="tg-account" value={value} onChange={setValue} invalid={Boolean(error)} autoFocus />
          {error ? (
            <FieldError>{error}</FieldError>
          ) : (
            <FieldDescription>{recipient ? t("settings.telegram.accountHelp", { recipient }) : t("settings.telegram.usernameHelp")}</FieldDescription>
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="lg" disabled={!next}>
            {t("settings.telegram.bindGetLink")}
          </Button>
          <Button type="button" size="lg" variant="ghost" onClick={onDone}>
            {t("common.cancel")}
          </Button>
        </div>
      </form>
      <LinkDialog status={status} username={next} open={confirming} onDone={onDone} onClose={() => setConfirming(false)} />
    </SettingsPanel>
  );
}

/** In the place of that step when the bind has arrived while the page watched. */
export function Bound() {
  const t = useT();
  return (
    <SettingsPanel>
      <div className="flex items-center gap-3">
        <Mascot mood="hello" live className="-my-1.5 -ml-1 size-12" />
        <p role="status" className="flex items-center gap-1.5 text-sm font-medium">
          <CheckIcon className="size-4 text-success" aria-hidden="true" />
          {t("settings.telegram.connected")}
        </p>
      </div>
    </SettingsPanel>
  );
}

/**
 * The one step left: the named account opens the one-time link (t.me/<bot>?start=<code>), or types the code. The code lives
 * only in this tab's memory; when it is gone or expired, the owner asks for a new one.
 */
export function BindStep({ status }: { status: TelegramStatus }) {
  const t = useT();
  const { data: bind } = useTelegramBind();
  const [asking, setAsking] = useState(false);
  const live = bind !== null && status.bindExpiresAt === bind.expiresAt && Date.parse(bind.expiresAt) > Date.now();
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");
  const owner = status.ownerUsername ? handle(status.ownerUsername) : t("settings.telegram.yourAccount");
  const recipient = recipientOf(status, t);

  return (
    <SettingsPanel className="gap-3">
      <div className="flex items-center gap-3">
        <Mascot mood="login" live={live} className="-my-1.5 -ml-1 size-12" />
        <div className="flex min-w-0 flex-col gap-0.5 text-sm">
          <h3 className="font-medium">{t("settings.telegram.waitingTitle", { owner })}</h3>
          <p className="text-muted-foreground">{recipient ? t("settings.telegram.movingDesc", { recipient }) : t("settings.telegram.waitingDesc")}</p>
        </div>
      </div>
      {live ? (
        <>
          {bind.url && (
            <Button asChild size="lg" className="self-start">
              <a href={bind.url} target="_blank" rel="noreferrer noopener">
                {t("settings.telegram.bindNow")}
                <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
          )}
          <div className="flex flex-col gap-0.5 text-sm text-muted-foreground">
            <p>
              {t("settings.telegram.bindFallback", { bot })}{" "}
              <code className="inline-block max-w-full rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all text-foreground select-all">
                /start {bind.code}
              </code>{" "}
              <CopyButton value={`/start ${bind.code}`} className="align-middle" />
            </p>
            <p>{t("settings.telegram.bindExpires", { time: formatClock(bind.expiresAt) })}</p>
          </div>
        </>
      ) : (
        <>
          {(bind || status.bindExpiresAt) && <p className="text-sm text-muted-foreground">{t("settings.telegram.bindExpired")}</p>}
          <Button size="lg" className="self-start" onClick={() => setAsking(true)}>
            <LinkIcon data-icon="inline-start" aria-hidden="true" />
            {t("settings.telegram.bindGetLink")}
          </Button>
        </>
      )}
      <LinkDialog status={status} username={status.ownerUsername ?? ""} open={asking} onClose={() => setAsking(false)} />
    </SettingsPanel>
  );
}
