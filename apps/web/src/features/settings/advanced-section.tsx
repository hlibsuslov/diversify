import { FlaskConicalIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { SimulateDepositDialog } from "@/features/activity/simulate-deposit-dialog";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { SettingsForm } from "./settings-form";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from "./settings-section";

export default function AdvancedSection() {
  const t = useT();
  const settings = useSettings();
  const s = settings.data;
  const key = s ? JSON.stringify([s.confirmations, s.marketData, s.maxDepositAgeSec]) : "";
  return (
    <SettingsPage title={t("settings.nav.advanced")} description={t("settings.pages.advanced")}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <SettingsForm key={key} settings={s} part="advanced">
          <SettingsSection icon={FlaskConicalIcon} title={t("settings.testTools")}>
            <SettingsGroup>
              <SettingsRow label={t("settings.testToolsRow")} help={t("settings.testToolsDesc")}>
                <SimulateDepositDialog />
              </SettingsRow>
            </SettingsGroup>
          </SettingsSection>
        </SettingsForm>
      )}
    </SettingsPage>
  );
}
