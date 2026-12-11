import { Link } from "react-router";
import { ArrowRightIcon, KeyRoundIcon, SendIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import type { TelegramStatus } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState } from "@/components/common/states";
import { useApiKeys } from "@/hooks/use-api-keys";
import { useTelegram, useTestTelegram } from "@/hooks/use-telegram";
import { timeAgo } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import type { ApiKey } from "@/lib/types";
import { BrandTile, IntegrationCard, StatusBadge, type StatusTone } from "./integration-card";
import { ScopeBadge, SCOPES } from "./scope-badge";

const NOTIFICATIONS_PAGE = "/settings/notifications";
const handle = (u: string) => (u.startsWith("@") ? u : `@${u}`);

const STATUS: Record<TelegramStatus["status"], { tone: StatusTone; label: MessageKey }> = {
  off: { tone: "neutral", label: "settings.integrations.notConnected" },
  waiting_for_start: { tone: "warning", label: "settings.telegram.statusWaiting" },
  active: { tone: "success", label: "settings.integrations.connected" },
  error: { tone: "danger", label: "settings.telegram.statusError" },
};

function CardSkeleton({ label }: { label: string }) {
  return <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={label} />;
}

/** Telegram at a glance. Setup, binding and what to report live on the Notifications page; this card links there. */
export function TelegramIntegration() {
  const t = useT();
  const tg = useTelegram();
  const test = useTestTelegram();

  if (tg.isPending) return <CardSkeleton label={t("settings.telegram.loading")} />;
  if (tg.isError) return <ErrorState error={tg.error} onRetry={() => void tg.refetch()} className="rounded-2xl" />;
  const status = tg.data;

  const state = STATUS[status.status];
  const bot = status.botUsername ? handle(status.botUsername) : null;
  const owner = status.ownerUsername ? handle(status.ownerUsername) : null;
  const n = status.notifications;
  const flags = [n.deposits, n.batches, n.confirmations, n.failures, n.lowGas, n.dailySummary];

  const facts = [
    bot && { label: t("settings.integrations.factBot"), value: bot },
    owner && status.status === "active" && { label: t("settings.integrations.factBound"), value: owner },
    owner && status.status === "waiting_for_start" && { label: t("settings.integrations.factWaitingFor"), value: owner },
    status.status === "active" && {
      label: t("settings.integrations.factReports"),
      value: t("settings.integrations.reportsOn", { on: flags.filter(Boolean).length, total: flags.length }),
    },
  ].filter((f): f is { label: string; value: string } => Boolean(f));

  const sendTest = (
    <Button
      variant={status.status === "active" ? "default" : "outline"}
      disabled={test.isPending}
      onClick={() =>
        test.mutate(undefined, {
          onSuccess: () => toast.success(t("settings.telegram.testSent"), { description: t("settings.telegram.testSentDesc") }),
          onError: (err) => toast.error(t("settings.telegram.testFailed"), { description: err.message }),
        })
      }
    >
      {test.isPending ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
      {t("settings.telegram.sendTest")}
    </Button>
  );
  const open = (label: string, primary: boolean) => (
    <Button asChild variant={primary ? "default" : "outline"}>
      <Link to={NOTIFICATIONS_PAGE}>
        {label}
        <ArrowRightIcon data-icon="inline-end" />
      </Link>
    </Button>
  );

  return (
    <IntegrationCard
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
            {sendTest}
            {open(t("settings.integrations.manage"), false)}
          </>
        ) : status.status === "error" ? (
          <>
            {open(t("settings.integrations.fix"), true)}
            {sendTest}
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

function lastUsed(keys: ApiKey[]): string | null {
  return keys.reduce<string | null>((latest, k) => (k.lastUsedAt && (!latest || k.lastUsedAt > latest) ? k.lastUsedAt : latest), null);
}

/** AI agents over MCP. "Connected" means a key has been used: that is the only sign an agent is really on the other end. */
export function AgentsIntegration() {
  const t = useT();
  const keys = useApiKeys();

  if (keys.isPending) return <CardSkeleton label={t("settings.keys.loading")} />;
  if (keys.isError) return <ErrorState error={keys.error} onRetry={() => void keys.refetch()} className="rounded-2xl" />;

  const list = keys.data;
  const last = lastUsed(list);
  const scopes = SCOPES.filter((s) => list.some((k) => k.scope === s.value));
  const facts =
    list.length === 0
      ? []
      : [
          { label: t("settings.integrations.factKeys"), value: t.plural("settings.integrations.keysCount", list.length) },
          { label: t("settings.integrations.factAccess"), value: scopes.map((s) => <ScopeBadge key={s.value} scope={s.value} />) },
          {
            label: t("settings.integrations.factLastActivity"),
            value: last ? timeAgo(last) : <span className="font-normal text-muted-foreground">{t("settings.keys.never")}</span>,
          },
        ];

  return (
    <IntegrationCard
      tile={<BrandTile src="/services/mcp.svg" corner="/services/claude.png" />}
      name={t("settings.integrations.agentsName")}
      tagline={t("settings.integrations.agentsTagline")}
      status={
        <StatusBadge tone={last ? "success" : "neutral"}>{last ? t("settings.integrations.connected") : t("settings.integrations.notConnected")}</StatusBadge>
      }
      facts={facts}
      actions={
        list.length === 0 ? (
          <Button onClick={() => goTo("key-name", true)}>
            <KeyRoundIcon data-icon="inline-start" />
            {t("settings.integrations.createKey")}
          </Button>
        ) : (
          <>
            <Button onClick={() => goTo("connect")}>
              <TerminalIcon data-icon="inline-start" />
              {t("settings.integrations.addToClaude")}
            </Button>
            <Button variant="outline" onClick={() => goTo("api-keys")}>
              {t("settings.integrations.manageKeys")}
            </Button>
          </>
        )
      }
    />
  );
}
