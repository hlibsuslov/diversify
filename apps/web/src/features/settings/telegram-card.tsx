import { useRef, useState, type FormEvent } from "react";
import { ExternalLinkIcon, InfoIcon, LinkIcon, SendIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { TelegramPatch, TelegramSetup, type TelegramStatus } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { ErrorState } from "@/components/common/states";
import { usePatchTelegram, useRebindTelegram, useRemoveTelegram, useSetupTelegram, useTelegram, useTelegramBind, useTestTelegram } from "@/hooks/use-telegram";
import { useRich, useT, type MessageKey } from "@/lib/i18n";
import { StatusBadge } from "./integration-card";
import { useUnsavedChanges } from "./leave-guard";
import { bareUsername, handle, TELEGRAM_STATUS } from "./notifications-model";
import { SettingsGroup, SettingsPanel, SettingsRow, SettingsSection } from "./settings-section";
import { TelegramReports } from "./telegram-reports";

/** Who gets the reports now: the chat bound by the last bind link. The username field is only who may bind next. */
function useRecipient(boundUserId: string | null): string {
  const t = useT();
  return boundUserId ? t("settings.telegram.recipientValue", { id: boundUserId }) : t("settings.telegram.recipientNone");
}

/**
 * Telegram on the Notifications page: the channel (bot, recipient, test) first, then changing or removing it, then what it
 * reports. Apply model: the username is a permission (who may bind) and is saved after a confirmation; the token is
 * write-only and leaves the form when it is sent or dropped; removing asks first.
 */
export function TelegramCard() {
  const t = useT();
  const tg = useTelegram();
  const [replacing, setReplacing] = useState(false);
  const status = tg.data;
  const badge = status ? TELEGRAM_STATUS[status.status] : null;

  return (
    <>
      <SettingsSection
        id="telegram"
        icon="/services/telegram.svg"
        title={t("settings.telegram.title")}
        badge={badge && <StatusBadge tone={badge.tone}>{t(badge.label)}</StatusBadge>}
        description={t("settings.telegram.desc")}
      >
        {tg.isPending ? (
          <Skeleton className="h-28 w-full rounded-2xl" role="status" aria-label={t("settings.telegram.loading")} />
        ) : tg.isError ? (
          <ErrorState error={tg.error} onRetry={() => void tg.refetch()} className="rounded-2xl" />
        ) : !status || status.status === "off" ? (
          <SetupForm onDone={() => setReplacing(false)} />
        ) : replacing ? (
          <SetupForm current={status} onDone={() => setReplacing(false)} onCancel={() => setReplacing(false)} />
        ) : status.status === "waiting_for_start" ? (
          <Waiting status={status} onReplace={() => setReplacing(true)} />
        ) : (
          <Connected status={status} onReplace={() => setReplacing(true)} />
        )}
      </SettingsSection>
      {status && status.status !== "off" && <TelegramReports status={status} />}
    </>
  );
}

function SetupForm({ current, onDone, onCancel }: { current?: TelegramStatus; onDone: () => void; onCancel?: () => void }) {
  const t = useT();
  const rich = useRich();
  const setup = useSetupTelegram();
  const [botToken, setBotToken] = useState("");
  const [owner, setOwner] = useState(current?.ownerUsername ?? "");
  const [errors, setErrors] = useState<{ botToken?: string; ownerUsername?: string; form?: string }>({});
  const recipient = useRecipient(current?.boundUserId ?? null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (setup.isPending) return;
    const parsed = TelegramSetup.safeParse({ botToken: botToken.trim(), ownerUsername: owner.trim() });
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) next[issue.path[0] === "botToken" ? "botToken" : "ownerUsername"] = issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    try {
      await setup.mutateAsync(parsed.data);
      onDone();
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : t("settings.telegram.connectFailed") });
    } finally {
      // The token was sent: it does not stay in the page, whatever the answer was.
      setBotToken("");
      setup.reset();
    }
  }

  function cancel() {
    setBotToken("");
    onCancel?.();
  }

  return (
    <SettingsPanel>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate autoComplete="off">
        {current && (
          <p className="flex items-start gap-2.5 rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>
              {t("settings.telegram.replaceNote", {
                bot: current.botUsername ? handle(current.botUsername) : t("settings.telegram.theBot"),
                recipient,
              })}
            </span>
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {rich("settings.telegram.setupIntro", {
            botfather: (
              <a
                href="https://t.me/BotFather"
                target="_blank"
                rel="noreferrer noopener"
                className="rounded-sm font-medium text-link underline underline-offset-2 outline-none focus-visible:bg-accent"
              >
                @BotFather
              </a>
            ),
            command: <code className="font-mono text-xs text-foreground">/newbot</code>,
          })}
        </p>
        <FieldGroup>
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
              aria-invalid={Boolean(errors.botToken)}
              placeholder="123456789:AA..."
            />
            {errors.botToken ? <FieldError>{errors.botToken}</FieldError> : <FieldDescription>{t("settings.telegram.tokenHelp")}</FieldDescription>}
          </Field>
          <Field data-invalid={Boolean(errors.ownerUsername) || undefined}>
            <FieldLabel htmlFor="tg-owner">{t("settings.telegram.username")}</FieldLabel>
            <UsernameInput id="tg-owner" size="xl" value={owner} onChange={setOwner} invalid={Boolean(errors.ownerUsername)} className="sm:max-w-xs" />
            {errors.ownerUsername ? (
              <FieldError>{errors.ownerUsername}</FieldError>
            ) : (
              <FieldDescription>{t("settings.telegram.usernameHelp")}</FieldDescription>
            )}
          </Field>
        </FieldGroup>
        {errors.form && (
          <Alert variant="danger" aria-live="assertive">
            <TriangleAlertIcon />
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="lg" loading={setup.isPending} disabled={!botToken.trim() || !owner.trim()}>
            {t("settings.telegram.connect")}
          </Button>
          {onCancel && (
            <Button type="button" size="lg" variant="outline" disabled={setup.isPending} onClick={cancel}>
              {t("settings.telegram.keepCurrent")}
            </Button>
          )}
        </div>
      </form>
    </SettingsPanel>
  );
}

/** A Telegram username field: the "@" is shown, not typed; the value is the bare name the API stores. */
function UsernameInput({
  id,
  value,
  onChange,
  invalid,
  size,
  className,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  size: "lg" | "xl";
  className?: string;
}) {
  return (
    <InputGroup size={size} className={className}>
      <InputGroupAddon aria-hidden="true">@</InputGroupAddon>
      <InputGroupInput
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/^@+/, ""))}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        aria-invalid={invalid}
        placeholder="yourname"
      />
    </InputGroup>
  );
}

/** Who may open the next bind link. Saving it is a permission change: it asks first and says what stays as it is. */
function OwnerRow({ status }: { status: TelegramStatus }) {
  const t = useT();
  const patch = usePatchTelegram();
  const current = status.ownerUsername ?? "";
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const recipient = useRecipient(status.boundUserId);
  const next = bareUsername(value);
  const dirty = next !== current;
  useUnsavedChanges(dirty);

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = TelegramPatch.safeParse({ ownerUsername: next });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? t("settings.telegram.invalidUsername"));
    setError(null);
    setConfirming(true);
  }

  return (
    <SettingsRow
      label={t("settings.telegram.ownerUsername")}
      help={t(status.boundUserId ? "settings.telegram.ownerHelpBound" : "settings.telegram.usernameHelp")}
      htmlFor="tg-owner-edit"
      error={error ?? undefined}
    >
      <form onSubmit={submit} className="flex w-full gap-2 sm:w-auto" noValidate>
        <UsernameInput
          id="tg-owner-edit"
          size="lg"
          value={value}
          onChange={setValue}
          invalid={Boolean(error)}
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
        />
        <Button type="submit" size="lg" variant="outline" disabled={!dirty || patch.isPending}>
          {t("settings.telegram.saveUsername")}
        </Button>
      </form>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("settings.telegram.usernameConfirmTitle", { owner: handle(next) })}
        description={t(status.boundUserId ? "settings.telegram.usernameConfirmBound" : "settings.telegram.usernameConfirmWaiting", {
          from: current ? handle(current) : "—",
          owner: handle(next),
          recipient,
        })}
        confirmLabel={t("settings.telegram.saveUsername")}
        pending={patch.isPending}
        onConfirm={async () => {
          const saved = await patch.mutateAsync({ ownerUsername: next });
          setValue(saved.ownerUsername ?? next);
          toast.success(t("settings.telegram.usernameUpdated"));
        }}
      />
    </SettingsRow>
  );
}

/** Sends one test message. Takes no second press while the first is on its way, even two clicks in the same frame. */
export function TestMessageButton({
  status,
  variant = "outline",
  label,
}: {
  status: TelegramStatus;
  variant?: "default" | "outline";
  /** A shorter name where space is tight; the accessible name stays the full one. */
  label?: string;
}) {
  const t = useT();
  const test = useTestTelegram();
  const busy = useRef(false);
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");

  function send() {
    if (busy.current) return;
    busy.current = true;
    test.mutate(undefined, {
      onSuccess: () => toast.success(t("settings.telegram.testSent"), { description: t("settings.telegram.testSentDesc", { bot }) }),
      onError: (err) => toast.error(t("settings.telegram.testFailed"), { description: err.message }),
      onSettled: () => {
        busy.current = false;
      },
    });
  }

  return (
    <Button variant={variant} size="lg" loading={test.isPending} onClick={send} aria-label={label ? t("settings.telegram.sendTest") : undefined}>
      <SendIcon data-icon="inline-start" aria-hidden="true" />
      {label ?? t("settings.telegram.sendTest")}
    </Button>
  );
}

function RemoveButton({ status, label }: { status: TelegramStatus; label: string }) {
  const t = useT();
  const remove = useRemoveTelegram();
  const [open, setOpen] = useState(false);
  const recipient = useRecipient(status.boundUserId);
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");
  return (
    <>
      <Button
        variant="outline"
        size="lg"
        className="text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10"
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("settings.telegram.disconnectTitle", { bot })}
        description={status.boundUserId ? t("settings.telegram.disconnectDesc", { recipient }) : t("settings.telegram.cancelSetupDesc")}
        confirmLabel={label}
        cancelLabel={status.boundUserId ? undefined : t("settings.telegram.keepSetup")}
        destructive
        pending={remove.isPending}
        onConfirm={async () => {
          await remove.mutateAsync();
          toast.success(t("settings.telegram.disconnected"));
        }}
      />
    </>
  );
}

/**
 * The one-time bind link (t.me/<bot>?start=<code>) and the typed fallback. The code lives only in this
 * tab's memory; when it is gone or expired, the owner asks for a new one.
 */
function BindLink({ status, getLabel }: { status: TelegramStatus; getLabel: MessageKey }) {
  const t = useT();
  const { data: bind } = useTelegramBind();
  const rebind = useRebindTelegram();
  const live = bind !== null && status.bindExpiresAt === bind.expiresAt && Date.parse(bind.expiresAt) > Date.now();
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");

  if (!live) {
    return (
      <div className="flex flex-col items-start gap-2">
        {bind && <p className="text-sm text-muted-foreground">{t("settings.telegram.bindExpired")}</p>}
        <Button
          size="lg"
          loading={rebind.isPending}
          onClick={() => rebind.mutate(undefined, { onError: (err) => toast.error(t("settings.telegram.bindFailed"), { description: err.message }) })}
        >
          <LinkIcon data-icon="inline-start" />
          {t(getLabel)}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {bind.url && (
        <Button asChild size="lg">
          <a href={bind.url} target="_blank" rel="noreferrer noopener">
            {t("settings.telegram.bindNow")}
            <ExternalLinkIcon data-icon="inline-end" />
          </a>
        </Button>
      )}
      <p className="text-sm text-muted-foreground">
        {t("settings.telegram.bindFallback", { bot })}{" "}
        <code className="select-all break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">/start {bind.code}</code>
      </p>
      <p className="text-xs text-muted-foreground">{t("settings.telegram.bindExpires")}</p>
    </div>
  );
}

function Waiting({ status, onReplace }: { status: TelegramStatus; onReplace: () => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <Alert variant="warning">
        <SendIcon />
        <AlertTitle>{t("settings.telegram.waitingTitle")}</AlertTitle>
        <AlertDescription>{t("settings.telegram.waitingDesc", { owner: status.ownerUsername ? ` (${handle(status.ownerUsername)})` : "" })}</AlertDescription>
      </Alert>
      <SettingsGroup>
        <div className="px-4 py-4 sm:px-5">
          <BindLink status={status} getLabel="settings.telegram.bindGetLink" />
        </div>
        {status.ownerUsername && <OwnerRow status={status} />}
      </SettingsGroup>
      <SettingsGroup>
        <SettingsRow label={t("settings.telegram.changeBotRow")} help={t("settings.telegram.changeBotHelp")}>
          <Button variant="outline" size="lg" onClick={onReplace}>
            {t("settings.telegram.differentBot")}
          </Button>
        </SettingsRow>
        <SettingsRow label={t("settings.telegram.cancelSetupRow")} help={t("settings.telegram.cancelSetupDesc")}>
          <RemoveButton status={status} label={t("settings.telegram.cancelSetup")} />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}

function Connected({ status, onReplace }: { status: TelegramStatus; onReplace: () => void }) {
  const t = useT();
  const rebind = useRebindTelegram();
  const recipient = useRecipient(status.boundUserId);
  // A re-bind link is pending on the server (the code itself is only in this tab, if it was issued here).
  const rebinding = status.bindExpiresAt !== null;
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");
  const link = status.botUsername ? `https://t.me/${status.botUsername.replace(/^@/, "")}` : null;

  return (
    <div className="flex flex-col gap-3">
      {status.status === "error" && (
        <Alert variant="danger">
          <TriangleAlertIcon />
          <AlertTitle>{t("settings.telegram.problemTitle")}</AlertTitle>
          <AlertDescription>{t("settings.telegram.problemHelp", { error: status.lastError ?? t("settings.telegram.notAccepted") })}</AlertDescription>
        </Alert>
      )}
      <SettingsGroup>
        <SettingsRow label={t("settings.telegram.botRow")} help={<span className="font-mono text-foreground">{bot}</span>}>
          {link && (
            <Button asChild variant="outline" size="lg">
              <a href={link} target="_blank" rel="noreferrer noopener">
                {t("settings.telegram.openChat")}
                <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
          )}
        </SettingsRow>
        <SettingsRow label={t("settings.telegram.recipient")} help={t("settings.telegram.recipientHelp")}>
          <span className="font-mono text-sm tabular-nums">{recipient}</span>
        </SettingsRow>
        {status.ownerUsername && <OwnerRow status={status} />}
        {rebinding && (
          <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
            <p className="text-sm text-muted-foreground">{t("settings.telegram.rebindHint")}</p>
            <BindLink status={status} getLabel="settings.telegram.bindGetLink" />
          </div>
        )}
        <SettingsRow label={t("settings.telegram.testRow")} help={t("settings.telegram.testHelp")}>
          <TestMessageButton status={status} label={t("settings.integrations.sendTest")} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup>
        {!rebinding && (
          <SettingsRow label={t("settings.telegram.rebindRow")} help={t("settings.telegram.rebindHint")}>
            <Button
              variant="outline"
              size="lg"
              loading={rebind.isPending}
              onClick={() => rebind.mutate(undefined, { onError: (err) => toast.error(t("settings.telegram.bindFailed"), { description: err.message }) })}
            >
              {t("settings.telegram.rebind")}
            </Button>
          </SettingsRow>
        )}
        <SettingsRow label={t("settings.telegram.changeBotRow")} help={t("settings.telegram.changeBotHelp")}>
          <Button variant="outline" size="lg" onClick={onReplace}>
            {t("settings.telegram.changeBot")}
          </Button>
        </SettingsRow>
        <SettingsRow label={t("settings.telegram.disconnectRow")} help={t("settings.telegram.disconnectHelp")}>
          <RemoveButton status={status} label={t("settings.telegram.disconnectBot")} />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
