import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChevronRightIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ModeIndicator } from "@/components/common/mode-indicator";
import { formatPct, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatDuration } from "./deposits-form";
import { agentsState, keysByScope } from "./integrations-model";
import { countReports } from "./notifications-model";
import { SCOPES } from "./scope-badge";
import { settingsPage, type SettingsPageId } from "./settings-map";
import type { Fetched, PageTone, StatusInput } from "./settings-status";
import { ToneDot } from "./settings-sidebar";

type Line = [label: string, value: ReactNode];

/**
 * One page of Settings as a card on the Overview: its name, a few lines of its current state, and the whole card is the way
 * in. Read-only. Each card waits for its own request (a skeleton), and one that failed says so instead of looking fine.
 */
function StatusCard<T>({ page, source, tone, lines }: { page: SettingsPageId; source: Fetched<T>; tone?: PageTone | undefined; lines: (data: T) => Line[] }) {
  const t = useT();
  const def = settingsPage(page);
  const Icon = def.icon;
  return (
    <Link
      to={def.to}
      className="group/card flex min-w-0 flex-col gap-3 rounded-2xl bg-card p-4 shadow-xs ring-1 ring-foreground/10 outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/60 sm:p-5"
    >
      <span className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-[1.125rem] shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t(def.label)}</span>
        {tone && <ToneDot tone={tone} />}
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover/card:translate-x-0.5" aria-hidden="true" />
      </span>
      {source.state === "loading" ? (
        <span className="flex flex-col gap-2" role="status" aria-label={t("settings.loading")}>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </span>
      ) : source.state === "error" ? (
        <span className="text-sm text-muted-foreground">{t("settings.shell.tone.unchecked")}</span>
      ) : (
        <span className="flex flex-col gap-1.5 text-sm">
          {lines(source.data).map(([label, value]) => (
            // The value is what the line is for: a long name gives way before it does.
            <span key={label} className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate text-muted-foreground">{label}</span>
              <span className="max-w-[70%] shrink-0 truncate text-right font-medium tabular-nums">{value}</span>
            </span>
          ))}
        </span>
      )}
    </Link>
  );
}

/** The state of each page that has one, from the answers in `input`. Nothing here can be changed. */
export function OverviewCards({ input, tones, className }: { input: StatusInput; tones: Partial<Record<SettingsPageId, PageTone>>; className?: string }) {
  const t = useT();
  const limit = (v: number | null) => (v === null ? t("strategies.fields.noLimit") : formatUsd(v));
  const onOff = (on: boolean) => t(on ? "settings.shell.stop.on" : "settings.shell.stop.off");
  const tg = { active: "tgActive", off: "tgOff", waiting_for_start: "tgWaiting", error: "tgError" } as const;
  return (
    <div className={cn("grid gap-4 xl:grid-cols-2", className)}>
      <StatusCard
        page="trading"
        source={input.settings}
        tone={tones.trading}
        lines={(s) => [
          [t("settings.mode.title"), <ModeIndicator key="m" live={s.tradingMode === "live"} />],
          [t("settings.shell.stop.title"), onOff(s.killSwitch)],
          [t("settings.form.maxSwap"), limit(s.globalMaxTradeUsd)],
          [t("settings.form.dailyTotal"), limit(s.globalDailyCapUsd)],
        ]}
      />
      <StatusCard
        page="crossChain"
        source={input.settings}
        tone={tones.crossChain}
        lines={(s) => [
          [t("settings.crossChain.enable"), onOff(s.crossChain.enabled)],
          [t("settings.crossChain.maxFee"), formatPct(s.crossChain.maxBridgeFeePct, { digits: 2 })],
          [t("settings.crossChain.dailyTransfer"), formatUsd(s.crossChain.dailyTransferUsd)],
        ]}
      />
      <StatusCard
        page="buying"
        source={input.settings}
        tone={tones.buying}
        lines={(s) => {
          const venues = Object.values(s.venues);
          return [[t("settings.venues.title"), t("settings.shell.overview.venuesOn", { on: venues.filter((v) => v.enabled).length, total: venues.length })]];
        }}
      />
      <StatusCard
        page="deposits"
        source={input.settings}
        tone={tones.deposits}
        lines={(s) => [[t("settings.form.ignoreOlder"), formatDuration(t, s.maxDepositAgeSec)]]}
      />
      <StatusCard
        page="integrations"
        source={input.keys}
        tone={tones.integrations}
        lines={(keys) => {
          // What the keys prove: how many, what they may do, and when one last called. Never "connected".
          const state = agentsState(keys);
          if (state.kind === "none") return [[t("settings.keys.title"), t("settings.shell.overview.none")]];
          const access = keysByScope(keys)
            .map((k) => `${t(SCOPES.find((x) => x.value === k.scope)?.label ?? "settings.keys.scopeRead")} ${k.count}`)
            .join(" · ");
          return [
            [t("settings.keys.title"), t.plural("settings.shell.overview.keysCount", keys.length)],
            [t("settings.keys.colAccess"), access],
            [t("settings.keys.colLastUsed"), state.kind === "used" ? `${timeAgo(state.at)} · ${state.by.name}` : t("settings.keys.neverUsed")],
          ];
        }}
      />
      <StatusCard
        page="notifications"
        source={input.telegram}
        tone={tones.notifications}
        lines={(s) => [
          ["Telegram", t(`settings.shell.overview.${tg[s.status]}`)],
          ...(s.botUsername && s.status === "active" ? [[t("settings.shell.overview.bot"), `@${s.botUsername.replace(/^@/, "")}`] satisfies Line] : []),
          ...(s.status !== "off"
            ? [[t("settings.integrations.factReports"), t("settings.integrations.reportsOn", countReports(s.notifications))] satisfies Line]
            : []),
        ]}
      />
      <StatusCard
        page="connections"
        source={input.providers}
        tone={tones.connections}
        lines={(p) => {
          const rpc = p.items.filter((i) => i.kind === "rpc");
          const keys = p.items.filter((i) => i.kind === "key");
          const own = (i: (typeof rpc)[number]) => i.source === "env" || i.source === "panel";
          return [
            [t("settings.connections.rpcTitle"), t("settings.shell.overview.own", { own: rpc.filter(own).length, total: rpc.length })],
            [
              t("settings.connections.keysTitle"),
              t("settings.shell.overview.keysSet", { set: keys.filter((i) => i.source !== "none").length, total: keys.length }),
            ],
          ];
        }}
      />
      <StatusCard
        page="security"
        source={input.vault}
        tone={tones.security}
        lines={(v) => [
          [t("wallets.security.vaultTitle"), t(v.unlocked ? "wallets.security.unlocked" : "wallets.security.locked")],
          ...(v.hasSeed
            ? [
                [
                  t("settings.shell.overview.phrase"),
                  t(v.seedBackedUp ? "settings.shell.overview.phraseOk" : "settings.shell.overview.phraseNo"),
                ] satisfies Line,
              ]
            : []),
        ]}
      />
    </div>
  );
}
