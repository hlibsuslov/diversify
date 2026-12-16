import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, KeyRoundIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useApiKeys } from "@/hooks/use-api-keys";
import { useTelegram } from "@/hooks/use-telegram";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { BrandTile, IntegrationCard, StatusBadge } from "./integration-card";
import { agentsState, keysByScope } from "./integrations-model";
import { countReports, handle, TELEGRAM_STATUS } from "./notifications-model";
import { ScopeBadge } from "./scope-badge";
import { TestMessageButton } from "./telegram-card";

const NOTIFICATIONS_PAGE = "/settings/notifications";
/** Where "Back" on the Notifications page returns to. */
const BACK = { back: "/settings/integrations#integration-telegram" };

function CardSkeleton({ label }: { label: string }) {
  return <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={label} />;
}

/** Telegram at a glance. Setup, binding and what to report live on the Notifications page; this card links there. */
export function TelegramIntegration() {
  const t = useT();
  const tg = useTelegram();

  if (tg.isPending) return <CardSkeleton label={t("settings.telegram.loading")} />;
  if (tg.isError) return <ErrorState error={tg.error} onRetry={() => void tg.refetch()} className="rounded-2xl" />;
  const status = tg.data;

  const state = TELEGRAM_STATUS[status.status];
  const bot = status.botUsername ? handle(status.botUsername) : null;
  const owner = status.ownerUsername ? handle(status.ownerUsername) : null;
  const { on, total } = countReports(status.notifications);

  const facts: { label: string; value: ReactNode }[] = [
    bot && { label: t("settings.integrations.factBot"), value: <span className="font-mono">{bot}</span> },
    status.boundUserId && {
      label: t("settings.telegram.recipient"),
      value: <span className="font-mono">{t("settings.telegram.recipientValue", { id: status.boundUserId })}</span>,
    },
    owner && status.status === "waiting_for_start" && { label: t("settings.integrations.factWaitingFor"), value: <span className="font-mono">{owner}</span> },
    status.status !== "off" && {
      label: t("settings.integrations.factReports"),
      value: (
        <Link
          to={`${NOTIFICATIONS_PAGE}#reports`}
          state={BACK}
          className="rounded-sm text-link underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {t("settings.integrations.reportsOn", { on, total })}
        </Link>
      ),
    },
  ].filter((f) => f !== null && f !== false && f !== "");

  const open = (label: string, primary: boolean) => (
    <Button asChild size="lg" variant={primary ? "default" : "outline"}>
      <Link to={`${NOTIFICATIONS_PAGE}#telegram`} state={BACK}>
        {label}
        <ArrowRightIcon data-icon="inline-end" />
      </Link>
    </Button>
  );

  return (
    <IntegrationCard
      id="integration-telegram"
      tile={<BrandTile src="/services/telegram.svg" />}
      name="Telegram"
      tagline={t("settings.integrations.telegramTagline")}
      status={<StatusBadge tone={state.tone}>{t(state.label)}</StatusBadge>}
      facts={facts}
      note={
        status.status === "error" && (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{status.lastError ?? t("settings.telegram.notAccepted")}</span>
          </p>
        )
      }
      actions={
        status.status === "active" ? (
          <>
            <TestMessageButton status={status} variant="default" label={t("settings.integrations.sendTest")} />
            {open(t("settings.integrations.manage"), false)}
          </>
        ) : status.status === "error" ? (
          <>
            {open(t("settings.integrations.fix"), true)}
            <TestMessageButton status={status} label={t("settings.integrations.sendTest")} />
          </>
        ) : status.status === "waiting_for_start" ? (
          open(t("settings.integrations.finishBinding"), true)
        ) : (
          open(t("settings.integrations.connectTelegram"), true)
        )
      }
    />
  );
}

/** Moves to a part of this page; the heading offsets in the section take care of the sticky header. */
function goTo(id: string, focus = false) {
  const el = document.getElementById(id);
  if (!el) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  if (focus) el.focus({ preventScroll: true });
}

/**
 * AI agents over MCP. The server knows which keys exist and when each was last used, not whether a client is connected right
 * now: the card says "used 21h ago by <key>", never "online", and counts the keys per access level instead of naming one.
 */
export function AgentsIntegration() {
  const t = useT();
  const keys = useApiKeys();

  if (keys.isPending) return <CardSkeleton label={t("settings.keys.loading")} />;
  if (keys.isError) return <ErrorState error={keys.error} onRetry={() => void keys.refetch()} className="rounded-2xl" />;

  const list = keys.data;
  const state = agentsState(list);
  const facts =
    list.length === 0
      ? []
      : [
          { label: t("settings.integrations.factKeys"), value: t.plural("settings.integrations.keysCount", list.length) },
          {
            label: t("settings.integrations.factAccess"),
            value: keysByScope(list).map((s) => (
              <span key={s.scope} className="inline-flex items-center gap-1 whitespace-nowrap">
                <ScopeBadge scope={s.scope} />
                <span className="tabular-nums">{t("settings.integrations.keysOfScope", { count: s.count })}</span>
              </span>
            )),
          },
          {
            label: t("settings.integrations.factLastActivity"),
            value:
              state.kind === "used" ? (
                <span>
                  {timeAgo(state.at)} <span className="font-normal text-muted-foreground">· {state.by.name}</span>
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">{t("settings.keys.neverUsed")}</span>
              ),
          },
        ];

  return (
    <IntegrationCard
      id="integration-agents"
      tile={<BrandTile src="/services/mcp.svg" corner="/services/claude.png" />}
      name={t("settings.integrations.agentsName")}
      tagline={t("settings.integrations.agentsTagline")}
      status={
        state.kind === "used" ? (
          <StatusBadge tone="success">{t("settings.integrations.agentsUsed")}</StatusBadge>
        ) : state.kind === "unused" ? (
          <StatusBadge tone="info">{t("settings.integrations.agentsUnused")}</StatusBadge>
        ) : (
          <StatusBadge tone="neutral">{t("settings.telegram.statusOff")}</StatusBadge>
        )
      }
      facts={facts}
      actions={
        list.length === 0 ? (
          <Button size="lg" onClick={() => goTo("key-name", true)}>
            <KeyRoundIcon data-icon="inline-start" />
            {t("settings.integrations.createKey")}
          </Button>
        ) : (
          <>
            <Button size="lg" onClick={() => goTo("connect")}>
              <TerminalIcon data-icon="inline-start" />
              {t("settings.integrations.connectClient")}
            </Button>
            <Button size="lg" variant="outline" onClick={() => goTo("api-keys")}>
              {t("settings.integrations.manageKeys")}
            </Button>
          </>
        )
      }
    />
  );
}
