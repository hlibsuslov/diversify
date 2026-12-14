import { useState } from "react";
import { InfoIcon, StoreIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useUpdateSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";

type VenueKey = keyof Settings["venues"];

/**
 * Execution venues beyond the routes pinned in code (owner only, each off by default). A venue is used only when its quote beats the
 * pinned route and its transaction passed the venue's guard; turning one on is confirmed, turning it off is not.
 */
export function VenuesCard({ settings }: { settings: Settings }) {
  const t = useT();
  const venues = settings.venues;
  const mutation = useUpdateSettings();
  const [confirming, setConfirming] = useState<VenueKey | null>(null);

  const set = (key: VenueKey, enabled: boolean) =>
    mutation
      .mutateAsync({ venues: { ...venues, [key]: { ...venues[key], enabled } } })
      .then(() => (enabled ? toast.warning(t("settings.venues.onToast")) : toast.success(t("settings.venues.offToast"))));

  const rows: { key: VenueKey; label: string; help: string }[] = [
    { key: "jupiterOrder", label: t("settings.venues.jupiter"), help: t("settings.venues.jupiterHelp") },
    { key: "uniswapApi", label: t("settings.venues.uniswap"), help: t("settings.venues.uniswapHelp") },
  ];

  return (
    <SettingsSection id="venues" icon={StoreIcon} title={t("settings.venues.title")} description={t("settings.venues.desc")}>
      <SettingsGroup>
        {rows.map((r) => (
          <SettingsRow key={r.key} inline label={r.label} help={r.help} htmlFor={`venue-${r.key}`}>
            <Switch
              id={`venue-${r.key}`}
              checked={venues[r.key].enabled}
              disabled={mutation.isPending}
              onCheckedChange={(on) => (on ? setConfirming(r.key) : void set(r.key, false))}
            />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsNote>
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.venues.note")}</span>
      </SettingsNote>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t("settings.venues.confirmTitle")}
        description={t("settings.venues.confirmDesc")}
        confirmLabel={t("settings.venues.confirmLabel")}
        pending={mutation.isPending}
        onConfirm={async () => {
          if (confirming) await set(confirming, true);
          setConfirming(null);
        }}
      />
    </SettingsSection>
  );
}
