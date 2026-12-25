import { useState } from "react";
import { CoinsIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetReclaimRent } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { RowStatus, trackRow } from "./row-status";
import { SettingsGroup, SettingsRow, SettingsSection } from "./settings-section";

/**
 * The engine closes the wallets' own empty Solana token accounts by itself (ADR 0026). Owner only, off by default. Turning it on is
 * confirmed, since the engine then signs these closes without asking; turning it off is not (apply model 1 and 2).
 */
export function ReclaimRentCard({ settings }: { settings: Settings }) {
  const t = useT();
  const mutation = useSetReclaimRent();
  const [confirming, setConfirming] = useState(false);
  const on = settings.reclaimRent.enabled;

  const set = (enabled: boolean) =>
    trackRow("reclaim-rent", () => mutation.mutateAsync({ enabled })).then(
      () => (enabled ? toast.warning(t("settings.rent.onToast")) : toast.success(t("settings.rent.offToast"))),
      () => undefined,
    );

  return (
    <SettingsSection id="rent" icon={CoinsIcon} title={t("settings.rent.title")}>
      <SettingsGroup>
        <SettingsRow label={t("settings.rent.label")} help={t("settings.rent.help")} htmlFor="reclaim-rent" inline>
          <RowStatus id="reclaim-rent" />
          <Switch id="reclaim-rent" checked={on} disabled={mutation.isPending} onCheckedChange={(next) => (next ? setConfirming(true) : void set(false))} />
        </SettingsRow>
      </SettingsGroup>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("settings.rent.confirmTitle")}
        description={t("settings.rent.confirmDesc")}
        confirmLabel={t("settings.rent.confirmLabel")}
        variant="warning"
        pending={mutation.isPending}
        onConfirm={async () => {
          await set(true);
          setConfirming(false);
        }}
      />
    </SettingsSection>
  );
}
