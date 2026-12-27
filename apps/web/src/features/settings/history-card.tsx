import { useState } from "react";
import { HistoryIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetHistory } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { RowStatus, trackRow } from "./row-status";
import { SettingsGroup, SettingsRow, SettingsSection } from "./settings-section";

/**
 * Whether what was bought stays in the statistics when its wallet or strategy is deleted (ADR 0029). Owner only, on by default. Turning it off
 * is confirmed, since every later deletion then can't be undone; turning it on is not.
 */
export function HistoryCard({ settings }: { settings: Settings }) {
  const t = useT();
  const mutation = useSetHistory();
  const [confirming, setConfirming] = useState(false);

  const set = (keep: boolean) =>
    trackRow("history", () => mutation.mutateAsync({ onRemove: keep ? "keep" : "erase" })).then(
      () => (keep ? toast.success(t("settings.history.onToast")) : toast.warning(t("settings.history.offToast"))),
      () => undefined,
    );

  return (
    <SettingsSection id="history" icon={HistoryIcon} title={t("settings.history.title")}>
      <SettingsGroup>
        <SettingsRow label={t("settings.history.label")} help={t("settings.history.help")} htmlFor="keep-history" inline>
          <RowStatus id="history" />
          <Switch
            id="keep-history"
            checked={settings.history.onRemove === "keep"}
            disabled={mutation.isPending}
            onCheckedChange={(next) => (next ? void set(true) : setConfirming(true))}
          />
        </SettingsRow>
      </SettingsGroup>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        figure="guest"
        title={t("settings.history.confirmTitle")}
        description={t("settings.history.confirmDesc")}
        confirmLabel={t("settings.history.confirmLabel")}
        variant="destructive"
        pending={mutation.isPending}
        onConfirm={async () => {
          await set(false);
          setConfirming(false);
        }}
      />
    </SettingsSection>
  );
}
