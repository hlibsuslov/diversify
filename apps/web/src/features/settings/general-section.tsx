import { useEffect } from "react";
import { useLocation } from "react-router";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { CrossChainCard } from "./cross-chain-card";
import { PricingPolicyCard } from "./pricing-policy-card";
import { ReclaimRentCard } from "./reclaim-rent-card";
import { VenuesCard } from "./venues-card";
import { SettingsForm } from "./settings-form";
import { SettingsPage } from "./settings-section";
import { TradingModeCard } from "./trading-mode-card";

/** Trading: the mode, the global limits and gas (saved together), then the venues and bridging the engine may use, and whether it reclaims Solana account deposits. */
export default function GeneralSection() {
  const t = useT();
  const settings = useSettings();
  const { hash } = useLocation();
  const s = settings.data;
  const ready = Boolean(s);
  // The form remounts when saved values change, so edits always start from the server state.
  const key = s ? JSON.stringify([s.gasReserve, s.gasTopUp, s.globalMaxTradeUsd, s.globalDailyCapUsd]) : "";

  // Back from Connections (#venues) or a deep link to a section: the page loads lazily, so scroll once the sections exist.
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  return (
    <SettingsPage title={t("settings.nav.general")} description={t("settings.pages.general")}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <>
          <TradingModeCard settings={s} />
          <SettingsForm key={key} settings={s} />
          <PricingPolicyCard settings={s} />
          <VenuesCard settings={s} />
          <CrossChainCard key={JSON.stringify(s.crossChain)} settings={s} />
          <ReclaimRentCard settings={s} />
        </>
      )}
    </SettingsPage>
  );
}
