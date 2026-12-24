import type { ReactNode } from "react";
import { Link } from "react-router";
import { FlaskConicalIcon, LockKeyholeIcon, LockKeyholeOpenIcon, type LucideIcon, OctagonXIcon, RepeatIcon, ZapIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SURFACE } from "./settings-section";
import type { Fetched, StatusInput } from "./settings-status";

/** One fact of the strip: what it is, its value in large type, and the way to where it is changed. */
function Cell<T>({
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
  children: (data: T) => ReactNode;
}) {
  const t = useT();
  return (
    <Link to={to} className="flex min-w-0 flex-col gap-1.5 bg-card px-4 py-3.5 outline-none hover:bg-accent/40 focus-visible:bg-accent/60 sm:px-5">
      <span className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">{label}</span>
      </span>
      {source.state === "loading" ? (
        <Skeleton className="h-6 w-24" role="status" aria-label={t("settings.loading")} />
      ) : source.state === "error" ? (
        <span className="text-sm text-muted-foreground">{t("settings.shell.tone.unchecked")}</span>
      ) : (
        <span className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-base leading-tight font-semibold sm:text-lg">{children(source.data)}</span>
      )}
    </Link>
  );
}

/**
 * The four facts that decide whether anything is bought at all: the trading mode, the emergency stop, the vault and how
 * many strategies run. Read-only; each cell leads to where it is changed. Four across on a wide screen, two by two on a phone.
 */
export function OverviewStrip({ input }: { input: StatusInput }) {
  const t = useT();
  const live = input.settings.state === "ok" && input.settings.data.tradingMode === "live";
  const locked = input.vault.state === "ok" && !input.vault.data.unlocked;
  return (
    <section aria-label={t("settings.shell.strip.label")} className={cn(SURFACE, "grid grid-cols-2 gap-px bg-border/70 lg:grid-cols-4")}>
      <Cell to="/settings/trading#trading-mode" icon={live ? ZapIcon : FlaskConicalIcon} label={t("settings.mode.title")} source={input.settings}>
        {(s) => (
          <>
            <span className={cn(s.tradingMode === "live" && "text-destructive")}>{t(s.tradingMode === "live" ? "mode.liveTag" : "mode.paperTag")}</span>
            <Badge variant={s.tradingMode === "live" ? "danger" : "neutral"} className="max-sm:hidden">
              {t(s.tradingMode === "live" ? "settings.shell.strip.real" : "settings.shell.strip.simulation")}
            </Badge>
          </>
        )}
      </Cell>
      <Cell to="/settings/trading#emergency-stop" icon={OctagonXIcon} label={t("settings.shell.stop.title")} source={input.settings}>
        {(s) => (
          <>
            <span className={cn(s.killSwitch && "text-destructive")}>{t(s.killSwitch ? "settings.shell.stop.on" : "settings.shell.stop.off")}</span>
            <Badge variant={s.killSwitch ? "danger" : "success"} className="max-sm:hidden">
              {t(s.killSwitch ? "settings.shell.strip.buysHeld" : "settings.shell.strip.buysRun")}
            </Badge>
          </>
        )}
      </Cell>
      <Cell to="/settings/security" icon={locked ? LockKeyholeIcon : LockKeyholeOpenIcon} label={t("wallets.security.vaultTitle")} source={input.vault}>
        {(v) => <span className={cn(!v.unlocked && "text-warning")}>{t(v.unlocked ? "wallets.security.unlocked" : "wallets.security.locked")}</span>}
      </Cell>
      <Cell to="/strategies" icon={RepeatIcon} label={t("settings.shell.strip.strategies")} source={input.overview}>
        {(o) => <span className="tabular-nums">{t("settings.shell.strip.running", { running: o.counts.activeStrategies, total: o.counts.strategies })}</span>}
      </Cell>
    </section>
  );
}
