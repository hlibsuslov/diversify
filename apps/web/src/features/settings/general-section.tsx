import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { CrossChainCard } from "./cross-chain-card";
import { VenuesCard } from "./venues-card";
import { SettingsForm } from "./settings-form";
import { SettingsPage } from "./settings-section";
import { TradingModeCard } from "./trading-mode-card";

/** The settings that matter most: mode, limits, gas. */
export default function GeneralSection() {
  const t = useT();
  const settings = useSettings();
  const s = settings.data;
  // The form remounts when saved values change, so edits always start from the server state.
  const key = s ? JSON.stringify([s.gasReserve, s.gasTopUp, s.globalMaxTradeUsd, s.globalDailyCapUsd]) : "";
  return (
    <SettingsPage title={t("settings.nav.general")} description={t("settings.pages.general")}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <>
          <TradingModeCard settings={s} />
          <VenuesCard settings={s} />
          <CrossChainCard key={JSON.stringify(s.crossChain)} settings={s} />
          <SettingsForm key={key} settings={s} part="general" />
        </>
      )}
    </SettingsPage>
  );
}
