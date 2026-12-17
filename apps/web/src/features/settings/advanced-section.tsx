import { FlaskConicalIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { SimulateDepositDialog } from "@/features/activity/simulate-deposit-dialog";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { AdvancedForm } from "./advanced-form";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from "./settings-section";

/** Advanced: deposit age and confirmations, market data (saved together), then the test tools, which save nothing. */
export default function AdvancedSection() {
  const t = useT();
  const settings = useSettings();
  const s = settings.data;
  // The form remounts when saved values change, so edits always start from the server state.
  const key = s ? JSON.stringify([s.confirmations, s.marketData, s.maxDepositAgeSec]) : "";
  return (
    <SettingsPage title={t("settings.nav.advanced")} description={t("settings.pages.advanced")}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <AdvancedForm key={key} settings={s}>
          <SettingsSection
            id="test-tools"
            icon={FlaskConicalIcon}
            title={t("settings.testTools")}
            badge={<Badge variant="neutral">{t("settings.advancedForm.testBadge")}</Badge>}
          >
            <SettingsGroup>
              <SettingsRow label={t("settings.testToolsRow")} help={t("settings.testToolsDesc")}>
                <SimulateDepositDialog />
              </SettingsRow>
            </SettingsGroup>
          </SettingsSection>
        </AdvancedForm>
      )}
    </SettingsPage>
  );
}
