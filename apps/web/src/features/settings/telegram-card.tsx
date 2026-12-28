import { useRef, useState, type ReactNode } from "react";
import { BellIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import type { TelegramStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { HelpLink } from "@/features/help/help-link";
import { useRemoveTelegram, useTelegram, useTestTelegram } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { handle, recipientOf, TELEGRAM_STATUS } from "./notifications-model";
import { SettingsSection, SettingsSubhead, SURFACE } from "./settings-section";
import { AccountForm, BindStep, Bound } from "./telegram-bind";
import { BotProfile } from "./telegram-profile";
import { TelegramReports } from "./telegram-reports";
import { SetupForm } from "./telegram-setup";

/**
 * Telegram on the Notifications page: the channel, then what it reports. Set up, the channel is two values (the bot, the
 * account it writes to) and one line of actions; a step left to take stands above them. The account is changed in its row;
 * another bot is connected after this one is disconnected. Design: docs/design/telegram-settings.md.
 */
export function TelegramCard() {
  const t = useT();
  const tg = useTelegram();
  const status = tg.data;
  const off = !status || status.status === "off";
  const badge = status ? TELEGRAM_STATUS[status.status] : null;

  return (
    <>
      <SettingsSection
        id="telegram"
        icon="/services/telegram.svg"
        title={t("settings.telegram.title")}
        badge={
          badge && (
            <Badge variant={badge.tone}>
              <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
              {t(badge.label)}
            </Badge>
          )
        }
        description={status?.status === "off" && t("settings.telegram.desc")}
        action={status?.status === "off" && <HelpLink topic="telegram" />}
      >
        {tg.isPending ? (
          <Skeleton className="h-28 w-full rounded-2xl" role="status" aria-label={t("settings.telegram.loading")} />
        ) : tg.isError ? (
          <ErrorState error={tg.error} onRetry={() => void tg.refetch()} className="rounded-2xl" />
        ) : off ? (
          <SetupForm />
        ) : (
          <Channel status={status} />
        )}
      </SettingsSection>
      {status && !off && <TelegramReports status={status} />}
    </>
  );
}

function Channel({ status }: { status: TelegramStatus }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  // The account's form was just closed: its button is back on the page and takes the focus it gave away.
  const [left, setLeft] = useState(false);
  const close = () => {
    setLeft(true);
    setEditing(false);
  };
  const bot = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");
  const bound = status.boundUserId !== null;
  const waiting = !bound || status.bindExpiresAt !== null;
  // Whose account it was while this page waited for the link: another one now means that the link was opened.
  const watched = useRef<{ was: string | null }>(null);
  if (waiting) watched.current = { was: status.boundUserId };
  const arrived = !waiting && watched.current !== null && watched.current.was !== status.boundUserId;

  return (
    <>
      {status.status === "error" && (
        <Notice
          role="alert"
          tone="danger"
          icon={TriangleAlertIcon}
          title={t("settings.telegram.problemTitle")}
          detail={serverText(status.lastError) ?? t("settings.telegram.notAccepted")}
        />
      )}
      {!editing && waiting && <BindStep status={status} />}
      {!editing && arrived && <Bound />}
      <SettingsSubhead>{t("settings.telegram.botGroup")}</SettingsSubhead>
      <div className={cn(SURFACE, "settings-rows")}>
        <BotProfile status={status} />
      </div>
      {!editing && (
        <>
          <SettingsSubhead>{t("settings.telegram.accountRow")}</SettingsSubhead>
          <dl className={cn(SURFACE, "settings-rows")}>
            <ChannelRow
              action={
                <ChangeButton label={t("settings.telegram.changeAccount")} focused={left} onClick={() => setEditing(true)}>
                  {t("settings.telegram.change")}
                </ChangeButton>
              }
            >
              <Account status={status} />
            </ChannelRow>
          </dl>
        </>
      )}
      {editing && <AccountForm status={status} onDone={close} />}
      <div className="settings-flat flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
        {bound && <TestMessageButton bot={bot} />}
        <RemoveButton status={status} />
      </div>
    </>
  );
}

/** One value of the channel and the way to change it. */
function ChannelRow({ action, children }: { action: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-2.5 pr-2 pl-4 sm:pr-3 sm:pl-5">
      <dd className="text-sm font-medium wrap-anywhere">{children}</dd>
      <dd>{action}</dd>
    </div>
  );
}

/** Who gets the reports: the username once Telegram has told it, and the id that is really checked. Before the bind: who may. */
function Account({ status }: { status: TelegramStatus }) {
  const t = useT();
  if (status.boundUserId === null) return status.ownerUsername ? handle(status.ownerUsername) : t("settings.telegram.recipientNone");
  if (!status.boundUsername) return <span className="tabular-nums">{t("settings.telegram.recipientValue", { id: status.boundUserId })}</span>;
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      {handle(status.boundUsername)}
      <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("settings.telegram.accountId", { id: status.boundUserId })}</span>
    </span>
  );
}

function ChangeButton({ label, focused, onClick, children }: { label: string; focused: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="ghost" size="lg" className="text-link hover:text-link" aria-label={label} autoFocus={focused} onClick={onClick}>
      {children}
    </Button>
  );
}

/** Sends one test message. Takes no second press while the first is on its way, even two clicks in the same frame. */
function TestMessageButton({ bot }: { bot: string }) {
  const t = useT();
  const test = useTestTelegram();
  const busy = useRef(false);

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
    <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" loading={test.isPending} onClick={send}>
      <BellIcon data-icon="inline-start" aria-hidden="true" />
      {t("settings.telegram.sendTest")}
    </Button>
  );
}

/** Removes the bot, or drops a setup nobody has bound yet: the same call, said as what the owner sees it as. */
function RemoveButton({ status }: { status: TelegramStatus }) {
  const t = useT();
  const remove = useRemoveTelegram();
  const [open, setOpen] = useState(false);
  const recipient = recipientOf(status, t);
  const label = t(recipient ? "settings.telegram.disconnectBot" : "settings.telegram.cancelSetup");
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="-mr-2 ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive"
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        figure="guest"
        title={t("settings.telegram.disconnectTitle")}
        description={recipient ? t("settings.telegram.disconnectDesc") : t("settings.telegram.cancelSetupDesc")}
        confirmLabel={label}
        cancelLabel={recipient ? undefined : t("settings.telegram.keepSetup")}
        variant="warning"
        pending={remove.isPending}
        onConfirm={async () => {
          await remove.mutateAsync();
          toast.success(t("settings.telegram.disconnected"));
        }}
      />
    </>
  );
}
