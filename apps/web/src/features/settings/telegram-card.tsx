import { useState, type FormEvent } from "react";
import { BellRingIcon, CheckCircle2Icon, ExternalLinkIcon, LinkIcon, SendIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { TelegramPatch, TelegramSetup, type TelegramNotifications, type TelegramStatus } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { ErrorState } from "@/components/common/states";
import { usePatchTelegram, useRebindTelegram, useRemoveTelegram, useSetupTelegram, useTelegram, useTelegramBind, useTestTelegram } from "@/hooks/use-telegram";
import { useRich, useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SettingsGroup, SettingsPanel, SettingsRow, SettingsSection } from "./settings-section";

const EVENTS: { key: Exclude<keyof TelegramNotifications, "dailySummaryAtUtc" | "dailySummary">; label: MessageKey; hint: MessageKey }[] = [
  { key: "deposits", label: "settings.telegram.evDeposits", hint: "settings.telegram.evDepositsHint" },
  { key: "batches", label: "settings.telegram.evBatches", hint: "settings.telegram.evBatchesHint" },
  { key: "confirmations", label: "settings.telegram.evConfirmations", hint: "settings.telegram.evConfirmationsHint" },
  { key: "failures", label: "settings.telegram.evFailures", hint: "settings.telegram.evFailuresHint" },
  { key: "lowGas", label: "settings.telegram.evLowGas", hint: "settings.telegram.evLowGasHint" },
];

const STATUS_BADGE = {
  off: { label: "settings.telegram.statusOff", variant: "neutral" },
  waiting_for_start: { label: "settings.telegram.statusWaiting", variant: "warning" },
  active: { label: "settings.telegram.statusActive", variant: "success" },
  error: { label: "settings.telegram.statusError", variant: "danger" },
} as const satisfies Record<string, { label: MessageKey; variant: string }>;

const handle = (u: string) => (u.startsWith("@") ? u : `@${u}`);

export function TelegramCard() {
  const t = useT();
  const tg = useTelegram();
  const [replacing, setReplacing] = useState(false);
  const status = tg.data;
  const badge = status ? STATUS_BADGE[status.status] : null;
  const connected = status !== undefined && !replacing && (status.status === "active" || status.status === "error");

  return (
    <>
      <SettingsSection
        id="telegram"
        icon="/services/telegram.svg"
        title={t("settings.telegram.title")}
        badge={badge && <Badge variant={badge.variant}>{t(badge.label)}</Badge>}
        description={t("settings.telegram.desc")}
      >
        {tg.isPending ? (
          <Skeleton className="h-28 w-full rounded-2xl" role="status" aria-label={t("settings.telegram.loading")} />
        ) : tg.isError ? (
          <ErrorState error={tg.error} onRetry={() => void tg.refetch()} className="rounded-2xl" />
        ) : !status || status.status === "off" || replacing ? (
          <SetupForm status={status} onDone={() => setReplacing(false)} onCancel={status && status.status !== "off" ? () => setReplacing(false) : undefined} />
        ) : status.status === "waiting_for_start" ? (
          <Waiting status={status} onReplace={() => setReplacing(true)} />
        ) : (
          <Connected status={status} onReplace={() => setReplacing(true)} />
        )}
      </SettingsSection>
      {connected && <Events status={status} />}
    </>
  );
}

function SetupForm({ status, onDone, onCancel }: { status: TelegramStatus | undefined; onDone: () => void; onCancel: (() => void) | undefined }) {
  const t = useT();
  const rich = useRich();
  const setup = useSetupTelegram();
  const [botToken, setBotToken] = useState("");
  const [owner, setOwner] = useState(status?.ownerUsername ?? "");
  const [errors, setErrors] = useState<{ botToken?: string; ownerUsername?: string; form?: string }>({});

  async function submit(e: FormEvent) {
    e.preventDefault();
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
      setBotToken("");
      onDone();
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : t("settings.telegram.connectFailed") });
    }
  }

  return (
    <SettingsPanel>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate autoComplete="off">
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
            <Input
              id="tg-owner"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              aria-invalid={Boolean(errors.ownerUsername)}
              placeholder="@yourname"
              className="sm:max-w-xs"
            />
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
          <Button type="submit" disabled={!botToken.trim() || !owner.trim() || setup.isPending}>
            {setup.isPending && <Spinner data-icon="inline-start" />}
            {t("settings.telegram.connect")}
          </Button>
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          )}
        </div>
      </form>
    </SettingsPanel>
  );
}

function OwnerRow({ current }: { current: string }) {
  const t = useT();
  const patch = usePatchTelegram();
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = TelegramPatch.safeParse({ ownerUsername: value.trim() });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? t("settings.telegram.invalidUsername"));
    setError(null);
    patch.mutate(parsed.data, { onSuccess: () => toast.success(t("settings.telegram.usernameUpdated")) });
  }
  return (
    <SettingsRow label={t("settings.telegram.ownerUsername")} help={t("settings.telegram.usernameHelp")} htmlFor="tg-owner-edit" error={error ?? undefined}>
      <form onSubmit={submit} className="flex w-full gap-2 sm:w-auto" noValidate>
        <Input
          id="tg-owner-edit"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          aria-invalid={Boolean(error)}
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
        />
        <Button type="submit" variant="outline" disabled={patch.isPending || value.trim() === current}>
          {t("settings.telegram.saveUsername")}
        </Button>
      </form>
    </SettingsRow>
  );
}

function RemoveButton({ label, className }: { label?: string; className?: string }) {
  const t = useT();
  const remove = useRemoveTelegram();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className={cn("text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10", className)}
        onClick={() => setOpen(true)}
      >
        {label ?? t("settings.telegram.disconnectBot")}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("settings.telegram.disconnectTitle")}
        description={t("settings.telegram.disconnectDesc")}
        confirmLabel={t("settings.telegram.disconnect")}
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
          disabled={rebind.isPending}
          onClick={() => rebind.mutate(undefined, { onError: (err) => toast.error(t("settings.telegram.bindFailed"), { description: err.message }) })}
        >
          {rebind.isPending ? <Spinner data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}
          {t(getLabel)}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {bind.url && (
        <Button asChild>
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
        <div className="px-4 py-3.5 sm:px-5">
          <BindLink status={status} getLabel="settings.telegram.bindGetLink" />
        </div>
        {status.ownerUsername && <OwnerRow current={status.ownerUsername} />}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3.5 sm:px-5">
          <Button variant="outline" onClick={onReplace}>
            {t("settings.telegram.differentBot")}
          </Button>
          <RemoveButton label={t("settings.telegram.cancelSetup")} className="sm:ml-auto" />
        </div>
      </SettingsGroup>
    </div>
  );
}

function Connected({ status, onReplace }: { status: TelegramStatus; onReplace: () => void }) {
  const t = useT();
  const test = useTestTelegram();
  const rebind = useRebindTelegram();
  // A re-bind link is pending on the server (the code itself is only in this tab, if it was issued here).
  const rebinding = status.bindExpiresAt !== null;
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
        {status.status !== "error" && (
          <SettingsRow
            label={
              <span className="inline-flex items-start gap-2 font-normal">
                <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                <span>
                  {t("settings.telegram.linked", {
                    bot: status.botUsername ? handle(status.botUsername) : t("settings.telegram.yourBot"),
                    owner: status.ownerUsername ? handle(status.ownerUsername) : t("settings.telegram.yourAccount"),
                  })}
                </span>
              </span>
            }
          >
            {link && (
              <Button asChild variant="outline">
                <a href={link} target="_blank" rel="noreferrer noopener">
                  {t("settings.telegram.openChat")}
                  <ExternalLinkIcon data-icon="inline-end" />
                </a>
              </Button>
            )}
          </SettingsRow>
        )}
        {status.ownerUsername && <OwnerRow current={status.ownerUsername} />}
        {rebinding && (
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
            <p className="text-sm text-muted-foreground">{t("settings.telegram.rebindHint")}</p>
            <BindLink status={status} getLabel="settings.telegram.bindGetLink" />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3.5 sm:px-5">
          <Button
            variant="outline"
            disabled={test.isPending}
            onClick={() =>
              test.mutate(undefined, {
                onSuccess: () => toast.success(t("settings.telegram.testSent"), { description: t("settings.telegram.testSentDesc") }),
                onError: (err) => toast.error(t("settings.telegram.testFailed"), { description: err.message }),
              })
            }
          >
            {test.isPending && <Spinner data-icon="inline-start" />}
            {t("settings.telegram.sendTest")}
          </Button>
          {!rebinding && (
            <Button
              variant="outline"
              disabled={rebind.isPending}
              onClick={() => rebind.mutate(undefined, { onError: (err) => toast.error(t("settings.telegram.bindFailed"), { description: err.message }) })}
            >
              {rebind.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.telegram.rebind")}
            </Button>
          )}
          <Button variant="outline" onClick={onReplace}>
            {t("settings.telegram.changeBot")}
          </Button>
          <RemoveButton className="sm:ml-auto" />
        </div>
      </SettingsGroup>
    </div>
  );
}

/** What the bot reports. Shown as its own section once the bot is linked. */
function Events({ status }: { status: TelegramStatus }) {
  const t = useT();
  const patch = usePatchTelegram();
  const n = status.notifications;
  const [time, setTime] = useState(n.dailySummaryAtUtc);
  const toggle = (key: keyof TelegramNotifications, value: boolean) => patch.mutate({ notifications: { [key]: value } });

  return (
    <SettingsSection icon={BellRingIcon} title={t("settings.telegram.sendWhen")}>
      <SettingsGroup list>
        {EVENTS.map((ev) => (
          <SettingsRow as="li" inline key={ev.key} htmlFor={`tg-${ev.key}`} label={t(ev.label)} help={t(ev.hint)}>
            <Switch id={`tg-${ev.key}`} checked={n[ev.key]} onCheckedChange={(v) => toggle(ev.key, v)} />
          </SettingsRow>
        ))}
        <SettingsRow as="li" htmlFor="tg-dailySummary" label={t("settings.telegram.dailySummary")} help={t("settings.telegram.dailySummaryHint")}>
          <label htmlFor="tg-summary-time" className="sr-only">
            {t("settings.telegram.summaryTime")}
          </label>
          <Input
            id="tg-summary-time"
            type="time"
            value={time}
            disabled={!n.dailySummary}
            onChange={(e) => setTime(e.target.value)}
            onBlur={() => /^\d{2}:\d{2}$/.test(time) && time !== n.dailySummaryAtUtc && patch.mutate({ notifications: { dailySummaryAtUtc: time } })}
            className="w-32 tabular-nums"
          />
          <span className="text-xs text-muted-foreground">UTC</span>
          <Switch id="tg-dailySummary" checked={n.dailySummary} onCheckedChange={(v) => toggle("dailySummary", v)} />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
