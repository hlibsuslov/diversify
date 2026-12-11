import { useState } from "react";
import { FlaskConicalIcon, InfoIcon, TriangleAlertIcon, ZapIcon } from "lucide-react";
import { toast } from "sonner";
import { LIVE_CONFIRM_PHRASE, type Settings } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetTradingMode } from "@/hooks/use-settings";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";

export function TradingModeCard({ settings }: { settings: Settings }) {
  const t = useT();
  const rich = useRich();
  const [backToPaper, setBackToPaper] = useState(false);
  const mutation = useSetTradingMode();
  const live = settings.tradingMode === "live";

  const badge = (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-semibold tracking-wider",
        live ? "bg-destructive text-destructive-foreground" : "bg-muted text-foreground",
      )}
    >
      {live ? <ZapIcon className="size-3" aria-hidden="true" /> : <FlaskConicalIcon className="size-3" aria-hidden="true" />}
      {live ? t("mode.live") : t("mode.paper")}
    </span>
  );

  return (
    <SettingsSection id="trading-mode" icon={live ? ZapIcon : FlaskConicalIcon} title={t("settings.mode.title")} tone={live ? "danger" : undefined}>
      <SettingsGroup>
        <SettingsRow label={badge} help={live ? t("settings.mode.descLive") : t("settings.mode.descPaper")}>
          {live ? (
            <Button variant="outline" onClick={() => setBackToPaper(true)}>
              {t("settings.mode.backToPaper")}
            </Button>
          ) : settings.liveAllowedByEnv ? (
            <Button
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(
                  { mode: "live", confirmPhrase: LIVE_CONFIRM_PHRASE },
                  { onSuccess: () => toast.warning(t("settings.mode.liveOn"), { description: t("settings.mode.liveOnDesc") }) },
                )
              }
            >
              {mutation.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.mode.enable")}
            </Button>
          ) : null}
        </SettingsRow>
        {!live && settings.liveAllowedByEnv && (
          <SettingsNote>
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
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
      <ConfirmDialog
        open={backToPaper}
        onOpenChange={setBackToPaper}
        title={t("settings.mode.confirmTitle")}
        description={t("settings.mode.confirmDesc")}
        confirmLabel={t("settings.mode.confirmLabel")}
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ mode: "paper" });
          toast.success(t("settings.mode.paperOn"));
        }}
      />
    </SettingsSection>
  );
}
