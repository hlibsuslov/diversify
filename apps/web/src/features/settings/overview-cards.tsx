import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChevronRightIcon } from "lucide-react";
import { CHAINS } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ModeIndicator } from "@/components/common/mode-indicator";
import { formatPct, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatDuration } from "./deposits-form";
import { agentsState, keysByScope } from "./integrations-model";
import { countReports } from "./notifications-model";
import { ScopeBadge } from "./scope-badge";
import { SETTINGS_GROUPS, settingsPage, type SettingsPageId } from "./settings-map";
import { checkedChains, type Fetched, type PageTone, type StatusInput } from "./settings-status";
import { ToneDot } from "./settings-sidebar";

type Line = [label: string, value: ReactNode];

/** Two answers one card needs: it waits for both, and says "couldn't check" when either is missing. */
function both<A, B>(a: Fetched<A>, b: Fetched<B>): Fetched<[A, B]> {
  if (a.state === "ok" && b.state === "ok") return { state: "ok", data: [a.data, b.data] };
  return a.state === "error" || b.state === "error" ? { state: "error" } : { state: "loading" };
}

/**
 * One page of Settings as a card on the Overview: its name, then its current state line by line, and the whole card is the
 * way in. Read-only. Each card waits for its own request (a skeleton), and one that failed says so instead of looking fine.
 */
function StatusCard<T>({ page, source, tone, lines }: { page: SettingsPageId; source: Fetched<T>; tone?: PageTone | undefined; lines: (data: T) => Line[] }) {
  const t = useT();
  const def = settingsPage(page);
  const Icon = def.icon;
  return (
    <Link
      to={def.to}
      className="group/card flex min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-xs ring-1 ring-foreground/10 outline-none transition-colors hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <span className="flex items-center gap-2.5 px-5 py-3.5 text-base font-semibold tracking-tight">
        <Icon className="size-[1.125rem] shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t(def.label)}</span>
        {tone && <ToneDot tone={tone} />}
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover/card:translate-x-0.5" aria-hidden="true" />
      </span>
      {source.state === "loading" ? (
        <span className="flex flex-col gap-3 border-t border-border/70 px-5 py-3.5" role="status" aria-label={t("settings.loading")}>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </span>
      ) : source.state === "error" ? (
        <span className="border-t border-border/70 px-5 py-3 text-sm text-muted-foreground">{t("settings.shell.tone.unchecked")}</span>
      ) : (
        lines(source.data).map(([label, value]) => (
          // The value is what the line is for: a long name gives way before it does.
          <span key={label} className="flex min-h-10 items-center justify-between gap-4 border-t border-border/70 px-5 py-2 text-sm">
            <span className="min-w-0 truncate text-muted-foreground">{label}</span>
            <span className="flex max-w-[70%] shrink-0 items-center justify-end gap-1.5 truncate text-right font-medium tabular-nums">{value}</span>
          </span>
        ))
      )}
    </Link>
  );
}

const OnOff = ({ on }: { on: boolean }) => {
  const t = useT();
  return <Badge variant={on ? "success" : "neutral"}>{t(on ? "settings.shell.stop.on" : "settings.shell.stop.off")}</Badge>;
};

type CardProps = { input: StatusInput; tones: Partial<Record<SettingsPageId, PageTone>> };

function TradingCards({ input, tones }: CardProps) {
  const t = useT();
  const limit = (v: number | null) => (v === null ? t("strategies.fields.noLimit") : formatUsd(v));
  return (
    <>
      <StatusCard
        page="trading"
        source={input.settings}
        tone={tones.trading}
        lines={(s) => {
          const chains = Object.keys(s.gasReserve).length;
          return [
            [t("settings.mode.title"), <ModeIndicator key="m" live={s.tradingMode === "live"} />],
            [t("settings.form.maxSwap"), limit(s.globalMaxTradeUsd)],
            [t("settings.form.dailyTotal"), limit(s.globalDailyCapUsd)],
            [
              t("settings.shell.overview.gas"),
              s.gasTopUp.enabled
                ? t.plural("settings.shell.overview.gasValue", chains, { times: s.gasTopUp.refillMultiple })
                : t.plural("settings.shell.overview.gasValueNoRefill", chains),
            ],
          ];
        }}
      />
      <StatusCard
        page="crossChain"
        source={input.settings}
        tone={tones.crossChain}
        lines={(s) => [
          [t("settings.crossChain.enable"), <OnOff key="e" on={s.crossChain.enabled} />],
          [t("settings.shell.overview.moves"), <OnOff key="l" on={s.crossChain.enabled && s.crossChain.autoLanes} />],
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
          return [
            [t("settings.shell.overview.stocks"), t(`strategies.policy.${s.defaultPricingPolicy}.name`)],
            [t("settings.venues.title"), t("settings.shell.overview.venuesOn", { on: venues.filter((v) => v.enabled).length, total: venues.length })],
          ];
        }}
      />
      <StatusCard
        page="deposits"
        source={input.settings}
        tone={tones.deposits}
        lines={(s) => [
          [t("settings.form.ignoreOlder"), formatDuration(t, s.maxDepositAgeSec)],
          [
            t("settings.shell.overview.confirmations"),
            Object.values(CHAINS)
              .filter((c) => c.kind === "evm" && !c.testnet && s.confirmations[c.key] !== undefined)
              .map((c) => `${c.nativeSymbol} ${s.confirmations[c.key]}`)
              .join(" · "),
          ],
        ]}
      />
    </>
  );
}

function AccessCards({ input, tones }: CardProps) {
  const t = useT();
  return (
    <>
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
                  <Badge key="p" variant={v.seedBackedUp ? "success" : "warning"}>
                    {t(v.seedBackedUp ? "settings.shell.overview.phraseOk" : "settings.shell.overview.phraseNo")}
                  </Badge>,
                ] satisfies Line,
              ]
            : []),
        ]}
      />
      <StatusCard
        page="integrations"
        source={both(input.keys, input.settings)}
        tone={tones.integrations}
        lines={([keys, s]) => {
          // What the keys prove: how many of each access, and when one last called. Never "connected".
          const state = agentsState(keys);
          const limits: Line[] = [
            [t("settings.shell.overview.sendPerDay"), formatUsd(s.keySends.dailyUsd)],
            [t("settings.shell.overview.buyPerDay"), formatUsd(s.keyBuys.dailyUsd)],
          ];
          if (state.kind === "none") return [[t("settings.keys.title"), t("settings.shell.overview.none")], ...limits];
          return [
            [
              t("settings.keys.title"),
              keysByScope(keys).map((k) => (
                <span key={k.scope} className="flex items-center gap-1">
                  <ScopeBadge scope={k.scope} />
                  <span className="text-muted-foreground">×{k.count}</span>
                </span>
              )),
            ],
            [t("settings.keys.colLastUsed"), state.kind === "used" ? `${timeAgo(state.at)} · ${state.by.name}` : t("settings.keys.neverUsed")],
            ...limits,
          ];
        }}
      />
    </>
  );
}

function ConnectionCards({ input, tones }: CardProps) {
  const t = useT();
  const tg = { active: "tgActive", off: "tgOff", waiting_for_start: "tgWaiting", error: "tgError" } as const;
  return (
    <>
      <StatusCard
        page="connections"
        source={both(input.providers, input.overview)}
        tone={tones.connections}
        lines={([p, o]) => {
          const keys = p.items.filter((i) => i.kind === "key");
          // Each chain's own report of its node, the one Home's dots read. No report yet is said, not counted as fine.
          const checked = checkedChains(o);
          const up = checked.filter((c) => c.healthy).length;
          return [
            [
              t("settings.connections.rpcTitle"),
              checked.length === 0 ? (
                t("settings.shell.overview.notChecked")
              ) : (
                <span key="n" className={cn("flex items-center gap-1.5", up < checked.length && "text-warning")}>
                  {up < checked.length && <ToneDot tone="warning" />}
                  {t("settings.shell.overview.answering", { ok: up, total: checked.length })}
                </span>
              ),
            ],
            [
              t("settings.connections.keysTitle"),
              t("settings.shell.overview.keysSet", { set: keys.filter((i) => i.source !== "none").length, total: keys.length }),
            ],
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
          [t("settings.integrations.factReports"), s.status === "off" ? "—" : t("settings.integrations.reportsOn", countReports(s.notifications))],
        ]}
      />
    </>
  );
}

const GROUP_CARDS = { trading: TradingCards, access: AccessCards, connections: ConnectionCards } as const;

/** The state of each page that has one, under the sidebar's groups. Nothing here can be changed. */
export function OverviewCards({ input, tones, className }: CardProps & { className?: string }) {
  const t = useT();
  return (
    <div className={cn("flex flex-col gap-6", className)}>
      {SETTINGS_GROUPS.map((g) => {
        const Cards = GROUP_CARDS[g.id];
        return (
          <section key={g.id} aria-label={t(g.label)} className="flex flex-col gap-2.5">
            <h2 className="px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">{t(g.label)}</h2>
            <div className="grid items-start gap-4 xl:grid-cols-2">
              <Cards input={input} tones={tones} />
            </div>
          </section>
        );
      })}
    </div>
  );
}
