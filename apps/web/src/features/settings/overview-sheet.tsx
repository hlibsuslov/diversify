import { SETTINGS_SURFACE } from "./settings-section";
import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  ArrowDownToLineIcon,
  ArrowLeftRightIcon,
  BellIcon,
  BotIcon,
  ChartCandlestickIcon,
  CheckCheckIcon,
  ChevronRightIcon,
  ClockIcon,
  FlaskConicalIcon,
  FuelIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  type LucideIcon,
  NotebookPenIcon,
  OctagonXIcon,
  RepeatIcon,
  RouteIcon,
  SendIcon,
  ServerIcon,
  ShoppingCartIcon,
  StoreIcon,
  WalletCardsIcon,
} from "lucide-react";
import { CHAINS } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { formatPct, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatDuration } from "./deposits-form";
import { agentsState, keysByScope } from "./integrations-model";
import { countReports } from "./notifications-model";
import { SCOPES } from "./scope-badge";
import { checkedChains, type Fetched, type StatusInput } from "./settings-status";

/** What a line says: the value, then quieter what goes with it. `tone` only backs up words that say it already. */
interface Said {
  value: ReactNode;
  note?: ReactNode;
  tone?: "danger" | "warning" | false | undefined;
}

/** Lines of the sheet share these columns, so every value starts at one edge and is read straight down. */
const LINE =
  "group/line -mx-3 grid grid-cols-[10rem_minmax(0,1fr)_1rem] items-start gap-x-4 rounded-lg px-3 py-1.5 text-sm outline-none transition-colors max-lg:min-h-11 max-lg:py-3 pointer-coarse:min-h-11 pointer-coarse:py-3 hover:bg-accent/50 focus-visible:bg-accent sm:grid-cols-[14.5rem_minmax(0,1fr)_1rem]";

/** One setting: its name, what it is now, and the whole line is the way to it. It waits for its own answer, and says so when there is none. */
function Line<T>({
  to,
  icon: Icon,
  label,
  source,
  children,
}: {
  to: string;
  icon: LucideIcon;
  label: string;
  source: Fetched<T>;
  children: (data: T) => Said;
}) {
  const t = useT();
  const said = source.state === "ok" ? children(source.data) : null;
  return (
    <li>
      <Link to={to} className={LINE}>
        <span className="flex items-start gap-2.5 text-muted-foreground">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {label}
        </span>
        {said ? (
          <span className="flex min-w-0 flex-wrap gap-x-2.5 wrap-anywhere tabular-nums">
            <span className={cn("font-medium", said.tone === "danger" && "text-destructive", said.tone === "warning" && "text-warning")}>{said.value}</span>
            {said.note && <span className="text-muted-foreground">{said.note}</span>}
          </span>
        ) : source.state === "error" ? (
          <span className="text-muted-foreground italic">{t("settings.shell.tone.unchecked")}</span>
        ) : (
          <Skeleton className="h-4 w-32 self-center" role="status" aria-label={t("settings.loading")} />
        )}
        <LineArrow />
      </Link>
    </li>
  );
}

/** Quiet until the line is pointed at; on a phone, where nothing is pointed at, always there. */
export function LineArrow({ className }: { className?: string }) {
  return (
    <ChevronRightIcon
      className={cn(
        "size-4 shrink-0 self-center text-muted-foreground lg:opacity-0 lg:group-hover/line:opacity-100 lg:group-focus-visible/line:opacity-100",
        className,
      )}
      aria-hidden="true"
    />
  );
}

/** A question on the left, its answers on the right; above them where there is no room beside. */
export function Asked({
  title,
  label,
  role,
  className,
  children,
}: {
  title: ReactNode;
  label: string;
  role?: "alert";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section role={role} aria-label={label} className={cn("grid items-start gap-x-6 gap-y-2 xl:grid-cols-[13rem_minmax(0,1fr)]", className)}>
      <h2 className="px-1 xl:pt-4 text-base leading-snug font-semibold tracking-tight text-balance">{title}</h2>
      <div className={cn(SETTINGS_SURFACE, "min-w-0 px-4 py-2 sm:px-5 sm:py-3")}>{children}</div>
    </section>
  );
}

type Props = { input: StatusInput };

/** The four facts that decide whether anything is bought at all. */
function RunLines({ input }: Props) {
  const t = useT();
  return (
    <ul>
      <Line to="/settings/trading#trading-mode" icon={FlaskConicalIcon} label={t("settings.mode.title")} source={input.settings}>
        {({ tradingMode }) =>
          tradingMode === "live"
            ? { value: t("mode.liveTag"), note: t("settings.shell.strip.real"), tone: "danger" }
            : { value: t("mode.paperTag"), note: t("settings.shell.strip.simulation") }
        }
      </Line>
      <Line to="/settings/trading#emergency-stop" icon={OctagonXIcon} label={t("settings.shell.stop.title")} source={input.settings}>
        {(s) =>
          s.killSwitch
            ? { value: t("settings.shell.stop.on"), note: t("settings.shell.strip.buysHeld"), tone: "danger" }
            : { value: t("settings.shell.stop.off") }
        }
      </Line>
      <Line to="/settings/security#vault-access" icon={LockKeyholeIcon} label={t("wallets.security.vaultTitle")} source={input.vault}>
        {(v) => ({ value: t(v.unlocked ? "wallets.security.unlocked" : "wallets.security.locked"), tone: !v.unlocked && "warning" })}
      </Line>
      <Line to="/strategies" icon={RepeatIcon} label={t("settings.shell.strip.strategies")} source={input.overview}>
        {({ counts: { strategies: total, activeStrategies: running } }) => ({
          value: total === 0 ? t("settings.shell.overview.none") : t("settings.shell.strip.running", { running, total }),
        })}
      </Line>
    </ul>
  );
}

function SpendLines({ input }: Props) {
  const t = useT();
  return (
    <ul>
      <Line to="/settings/trading#limits" icon={ShoppingCartIcon} label={t("settings.shell.line.buys")} source={input.settings}>
        {({ globalMaxTradeUsd: swap, globalDailyCapUsd: day, tradingMode }) => ({
          value: swap === null ? t("settings.shell.line.swapNoLimit") : t("settings.shell.line.perSwap", { usd: formatUsd(swap) }),
          note: day === null ? t("settings.shell.line.dayNoLimit") : t("settings.shell.line.perDay", { usd: formatUsd(day) }),
          tone: (swap === 0 || day === 0 || (tradingMode === "live" && swap === null && day === null)) && "warning",
        })}
      </Line>
      <Line to="/settings/cross-chain#cross-chain" icon={ArrowLeftRightIcon} label={t("settings.shell.line.transfers")} source={input.settings}>
        {({ crossChain: c }) => ({
          value: t("settings.shell.line.perDay", { usd: formatUsd(c.dailyTransferUsd) }),
          note: t("settings.shell.line.feeUpTo", { pct: formatPct(c.maxBridgeFeePct, { digits: 2 }) }),
        })}
      </Line>
      <Line to="/settings/integrations#key-limits" icon={WalletCardsIcon} label={t("settings.shell.line.allKeys")} source={input.settings}>
        {(s) => ({ value: t("settings.shell.line.keysSpend", { buy: formatUsd(s.keyBuys.dailyUsd), send: formatUsd(s.keySends.dailyUsd) }) })}
      </Line>
      <Line to="/settings/trading#gas" icon={FuelIcon} label={t("settings.shell.overview.gas")} source={input.settings}>
        {({ gasReserve, gasTopUp }) => ({
          value: t.plural("settings.shell.line.chains", Object.keys(gasReserve).length),
          note: gasTopUp.enabled ? t("settings.shell.line.refill", { times: gasTopUp.refillMultiple }) : t("settings.shell.line.noRefill"),
        })}
      </Line>
    </ul>
  );
}

function BuyLines({ input }: Props) {
  const t = useT();
  return (
    <ul>
      <Line to="/settings/buying#stock-buying" icon={ChartCandlestickIcon} label={t("settings.shell.overview.stocks")} source={input.settings}>
        {(s) => ({ value: t(`strategies.policy.${s.defaultPricingPolicy}.name`) })}
      </Line>
      <Line to="/settings/buying#venues" icon={StoreIcon} label={t("settings.venues.title")} source={input.settings}>
        {(s) => {
          const venues = Object.values(s.venues);
          return { value: t("settings.shell.overview.someOn", { on: venues.filter((v) => v.enabled).length, total: venues.length }) };
        }}
      </Line>
      <Line to="/settings/cross-chain#cross-chain" icon={RouteIcon} label={t("settings.crossChain.enable")} source={input.settings}>
        {({ crossChain: c }) =>
          c.enabled
            ? { value: t("settings.shell.stop.on"), note: t(c.autoLanes ? "settings.shell.line.movesOn" : "settings.shell.line.movesOff") }
            : { value: t("settings.shell.stop.off") }
        }
      </Line>
      <Line to="/settings/deposits#deposits" icon={ArrowDownToLineIcon} label={t("settings.shell.pages.deposits")} source={input.settings}>
        {(s) => ({ value: t("settings.shell.summary.deposits", { age: formatDuration(t, s.maxDepositAgeSec) }) })}
      </Line>
      <Line to="/settings/deposits#confirmations" icon={CheckCheckIcon} label={t("settings.shell.overview.confirmations")} source={input.settings}>
        {(s) => ({
          value: Object.values(CHAINS)
            .filter((c) => c.kind === "evm" && !c.testnet && s.confirmations[c.key] !== undefined)
            .map((c) => `${c.nativeSymbol} ${s.confirmations[c.key]}`)
            .join(" · "),
        })}
      </Line>
    </ul>
  );
}

function AccessLines({ input }: Props) {
  const t = useT();
  return (
    <ul>
      <Line to="/settings/security#recovery" icon={NotebookPenIcon} label={t("settings.shell.overview.phrase")} source={input.vault}>
        {(v) =>
          v.hasSeed
            ? { value: t(v.seedBackedUp ? "settings.shell.overview.phraseOk" : "settings.shell.overview.phraseNo"), tone: !v.seedBackedUp && "warning" }
            : { value: t("wallets.security.notSetUp") }
        }
      </Line>
      <Line to="/settings/integrations#api-keys" icon={BotIcon} label={t("settings.keys.title")} source={input.keys}>
        {(keys) =>
          keys.length === 0
            ? { value: t("settings.shell.overview.none") }
            : {
                value: t.plural("settings.shell.overview.keysCount", keys.length),
                note: keysByScope(keys)
                  .map((k) => `${t(SCOPES.find((s) => s.value === k.scope)!.label)} ×${k.count}`)
                  .join(" · "),
              }
        }
      </Line>
      {/* What the keys prove: when one last called. Never "connected". */}
      {input.keys.state === "ok" && input.keys.data.length > 0 && (
        <Line to="/settings/integrations#api-keys" icon={ClockIcon} label={t("settings.keys.colLastUsed")} source={input.keys}>
          {(keys) => {
            const state = agentsState(keys);
            return state.kind === "used" ? { value: timeAgo(state.at), note: state.by.name } : { value: t("settings.keys.neverUsed") };
          }}
        </Line>
      )}
    </ul>
  );
}

const TELEGRAM = { active: "tgActive", off: "tgOff", waiting_for_start: "tgWaiting", error: "tgError" } as const;

function ReachLines({ input }: Props) {
  const t = useT();
  return (
    <ul>
      <Line to="/settings/connections#rpc" icon={ServerIcon} label={t("settings.connections.rpcTitle")} source={input.overview}>
        {(o) => {
          // Each chain's own report of its node, the one Home's dots read. No report yet is said, not counted as fine.
          const checked = checkedChains(o);
          const up = checked.filter((c) => c.healthy).length;
          if (checked.length === 0) return { value: t("settings.shell.overview.notChecked") };
          return { value: t("settings.shell.overview.answering", { ok: up, total: checked.length }), tone: up < checked.length && "warning" };
        }}
      </Line>
      <Line to="/settings/connections#keys" icon={KeyRoundIcon} label={t("settings.connections.keysTitle")} source={input.providers}>
        {(p) => {
          const keys = p.items.filter((i) => i.kind === "key");
          return { value: t("settings.shell.overview.keysSet", { set: keys.filter((i) => i.source !== "none").length, total: keys.length }) };
        }}
      </Line>
      <Line to="/settings/notifications#telegram" icon={SendIcon} label="Telegram" source={input.telegram}>
        {(s) => ({
          value: t(`settings.shell.overview.${TELEGRAM[s.status]}`),
          note: s.botUsername && s.status === "active" && `@${s.botUsername.replace(/^@/, "")}`,
          tone: s.status === "error" && "warning",
        })}
      </Line>
      {input.telegram.state === "ok" && input.telegram.data.status !== "off" && (
        <Line to="/settings/notifications#reports" icon={BellIcon} label={t("settings.integrations.factReports")} source={input.telegram}>
          {(s) => ({ value: t("settings.shell.overview.someOn", countReports(s.notifications)) })}
        </Line>
      )}
    </ul>
  );
}

const QUESTIONS = [
  { id: "run", Lines: RunLines },
  { id: "spend", Lines: SpendLines },
  { id: "buy", Lines: BuyLines },
  { id: "access", Lines: AccessLines },
  { id: "reach", Lines: ReachLines },
] as const;

/**
 * How everything is set, as one sheet of lines grouped by the question they answer. Read-only: a line leads to the setting it names. On a phone
 * only the first question is here, the index of pages below it has the rest.
 */
export function OverviewSheet({ input }: Props) {
  const t = useT();
  return QUESTIONS.map(({ id, Lines }) => (
    <Asked key={id} title={t(`settings.shell.ask.${id}`)} label={t(`settings.shell.ask.${id}`)} className={cn(id !== "run" && "max-lg:hidden")}>
      <Lines input={input} />
    </Asked>
  ));
}
