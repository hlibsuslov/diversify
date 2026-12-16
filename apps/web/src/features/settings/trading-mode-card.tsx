import { useState } from "react";
import { ArrowRightIcon, FlaskConicalIcon, InfoIcon, LockKeyholeIcon, TriangleAlertIcon, ZapIcon } from "lucide-react";
import { toast } from "sonner";
import { LIVE_CONFIRM_PHRASE, type Settings } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { ModeIndicator } from "@/components/common/mode-indicator";
import { useOverview } from "@/hooks/use-overview";
import { useSetTradingMode } from "@/hooks/use-settings";
import { useVault } from "@/hooks/use-vault";
import { formatUsd } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";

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
    <SettingsSection
      id="trading-mode"
      icon={live ? ZapIcon : FlaskConicalIcon}
      title={t("settings.mode.title")}
      description={t("settings.mode.scope")}
      tone={live ? "danger" : undefined}
    >
      <SettingsGroup>
        <SettingsRow label={<ModeIndicator live={live} className="h-7 text-sm" />} help={live ? t("settings.mode.descLive") : t("settings.mode.descPaper")}>
          {live ? (
            <Button variant="outline" size="lg" onClick={() => setConfirm("paper")}>
              {t("settings.mode.backToPaper")}
            </Button>
          ) : settings.liveAllowedByEnv ? (
            <Button variant="destructive" size="lg" onClick={() => setConfirm("live")}>
              {t("settings.mode.enable")}
            </Button>
          ) : null}
        </SettingsRow>
        {running !== undefined && total !== undefined && (
          <SettingsRow
            label={t("settings.mode.strategies")}
            help={live ? t("settings.mode.strategiesLive", { running, total }) : t("settings.mode.strategiesPaper", { running, total })}
          />
        )}
        {!live && settings.liveAllowedByEnv && (
          <SettingsNote>
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <span>{t("settings.mode.oneClickWarning")}</span>
          </SettingsNote>
        )}
        {!live && !settings.liveAllowedByEnv && (
          <SettingsNote>
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{rich("settings.mode.envOff", { env: <code className="font-mono text-xs text-foreground">DIVERSIFY_ALLOW_LIVE=true</code> })}</span>
          </SettingsNote>
        )}
      </SettingsGroup>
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
    </SettingsSection>
  );
}

/** Now → after, in words, so the direction of the change can't be misread. */
function ModeChange({ live }: { live: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-3 py-2.5 text-sm">
      <span className="sr-only">{t("settings.mode.now")}</span>
      <ModeIndicator live={!live} />
      <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">{t("settings.mode.after")}</span>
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
      destructive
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
        {locked && (
          <p className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2.5 text-warning">
            <LockKeyholeIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("settings.mode.vaultLocked")}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
