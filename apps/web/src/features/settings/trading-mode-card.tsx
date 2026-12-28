import { useState } from "react";
import { LockKeyholeIcon, OctagonXIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { LIVE_CONFIRM_PHRASE, type Settings } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { useKillSwitchDialog } from "@/components/layout/kill-switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Notice } from "@/components/common/notice";
import { ModeIndicator } from "@/components/common/mode-indicator";
import { useOverview } from "@/hooks/use-overview";
import { useSetTradingMode } from "@/hooks/use-settings";
import { useVault } from "@/hooks/use-vault";
import { formatUsd } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";

/**
 * Paper or live for the whole account. Both directions are confirmed (apply model 2): going live names what it reaches
 * (running strategies, global limits) and still sends the server's confirmation phrase; the server also checks the
 * environment switch and the vault, so a refusal there keeps the dialog open with the server's reason.
 */
export function TradingModeCard({ settings }: { settings: Settings }) {
  const t = useT();
  const rich = useRich();
  const [confirm, setConfirm] = useState<"live" | "paper" | null>(null);
  const mutation = useSetTradingMode();
  const overview = useOverview();
  const live = settings.tradingMode === "live";
  const running = overview.data?.counts.activeStrategies;
  const total = overview.data?.counts.strategies;

  return (
    <div className="grid min-w-0 gap-6 sm:grid-cols-2 sm:gap-8">
      <EmergencyStop />
      <section id="trading-mode" aria-label={t("settings.mode.title")} className="flex min-w-0 scroll-mt-24 flex-col items-start gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-base font-semibold tracking-tight">{t("settings.mode.title")}</h2>
          <ModeIndicator live={live} className="text-xs" />
        </div>
        <p className="mb-2 text-sm text-muted-foreground">
          {live ? t("settings.mode.descLive") : t("settings.mode.descPaper")}
          {running !== undefined && total !== undefined && ` ${t(live ? "settings.mode.strategiesLive" : "settings.mode.strategiesPaper", { running, total })}`}
        </p>
        {live ? (
          <Button className="mt-auto" variant="outline" size="lg" onClick={() => setConfirm("paper")}>
            {t("settings.mode.backToPaper")}
          </Button>
        ) : settings.liveAllowedByEnv ? (
          <Button className="mt-auto" variant="destructive" size="lg" onClick={() => setConfirm("live")}>
            {t("settings.mode.enable")}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {rich("settings.mode.envOff", { env: <code className="font-mono text-foreground">DIVERSIFY_ALLOW_LIVE=true</code> })}
          </p>
        )}
      </section>
      <GoLiveDialog
        open={confirm === "live"}
        onOpenChange={(open) => !open && setConfirm(null)}
        settings={settings}
        running={running}
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ mode: "live", confirmPhrase: LIVE_CONFIRM_PHRASE });
          toast.warning(t("settings.mode.liveOn"), { description: t("settings.mode.liveOnDesc") });
        }}
      />
      <ConfirmDialog
        open={confirm === "paper"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("settings.mode.confirmTitle")}
        description={t("settings.mode.confirmDesc")}
        confirmLabel={t("settings.mode.confirmLabel")}
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ mode: "paper" });
          toast.success(t("settings.mode.paperOn"));
        }}
      >
        <ModeChange live={false} />
      </ConfirmDialog>
    </div>
  );
}

/**
 * The emergency stop beside the mode it overrides. It opens the same confirmation as the account menu and the banner
 * (apply model 2): nothing stops or resumes from this row without it.
 */
function EmergencyStop() {
  const t = useT();
  const { on, ready, openDialog, dialog } = useKillSwitchDialog();
  return (
    <section id="emergency-stop" aria-label={t("settings.shell.stop.title")} className="flex min-w-0 scroll-mt-24 flex-col items-start gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold tracking-tight">{t("settings.shell.stop.title")}</h2>
        {ready && (
          <span className={on ? "text-xs font-medium text-danger" : "text-xs text-muted-foreground"}>
            {t(on ? "settings.shell.stop.on" : "settings.shell.stop.off")}
          </span>
        )}
      </div>
      <p className="mb-2 text-sm text-muted-foreground">{t(on ? "settings.shell.stop.helpOn" : "settings.shell.stop.help")}</p>
      <Button className="mt-auto" variant="outline" size="lg" disabled={!ready} onClick={openDialog}>
        {on ? <PlayIcon data-icon="inline-start" aria-hidden="true" /> : <OctagonXIcon data-icon="inline-start" aria-hidden="true" />}
        {t(on ? "settings.shell.stop.resume" : "settings.shell.stop.stop")}
      </Button>
      {dialog}
    </section>
  );
}

/** Now → after, in words, so the direction of the change can't be misread. */
function ModeChange({ live }: { live: boolean }) {
  const t = useT();
  return (
    <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
      <span className="text-muted-foreground">{t("settings.mode.now")}</span>
      <ModeIndicator live={!live} />
      <span className="text-muted-foreground">{t("settings.mode.after")}</span>
      <ModeIndicator live={live} />
    </div>
  );
}

function GoLiveDialog({
  open,
  onOpenChange,
  settings,
  running,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  running: number | undefined;
  pending: boolean;
  onConfirm: () => Promise<void>;
}) {
  const t = useT();
  const vault = useVault();
  const locked = vault.data?.unlocked === false;
  const limit = (v: number | null) => (v === null ? t("settings.mode.noLimit") : formatUsd(v));
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.mode.liveConfirmTitle")}
      description={t("settings.mode.liveConfirmDesc")}
      confirmLabel={t("settings.mode.goLive")}
      variant="destructive"
      pending={pending}
      disabled={locked}
      onConfirm={onConfirm}
    >
      <div className="flex flex-col gap-3 text-sm">
        <ModeChange live />
        <ul className="flex flex-col gap-2 text-muted-foreground">
          {running !== undefined && <li>{running > 0 ? t.plural("settings.mode.affected", running) : t("settings.mode.noneRunning")}</li>}
          <li>{t("settings.mode.limitsNow", { max: limit(settings.globalMaxTradeUsd), daily: limit(settings.globalDailyCapUsd) })}</li>
          <li>{t("settings.mode.stopHint")}</li>
        </ul>
        {locked && <Notice tone="warning" icon={LockKeyholeIcon} title={t("settings.mode.vaultLocked")} />}
      </div>
    </ConfirmDialog>
  );
}
