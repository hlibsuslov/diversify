import type { ReactNode } from "react";
import type { Settings } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { SimulateDepositDialog } from "@/features/activity/simulate-deposit-dialog";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { FlaskConicalIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DepositsForm } from "./deposits-form";
import { CrossChainCard } from "./cross-chain-card";
import { GasCard } from "./gas-card";
import { LimitsCard } from "./limits-card";
import { PricingPolicyCard } from "./pricing-policy-card";
import { HistoryCard } from "./history-card";
import { ReclaimRentCard } from "./reclaim-rent-card";
import type { SettingsPageId } from "./settings-map";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from "./settings-section";
import { TradingModeCard } from "./trading-mode-card";
import { VenuesCard } from "./venues-card";

/** A page that reads /settings: a skeleton while it loads, the error with a retry, then its cards. */
function SettingsDataPage({ page, children }: { page: SettingsPageId; children: (s: Settings) => ReactNode }) {
  const t = useT();
  const settings = useSettings();
  const s = settings.data;
  return (
    <SettingsPage page={page}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        children(s)
      )}
    </SettingsPage>
  );
}

/** Mode & limits: paper or live and the emergency stop, the global spending limits, the gas reserves, the reclaim of Solana account deposits, the history of what is deleted. Each group saves alone. */
export function TradingSection() {
  return (
    <SettingsDataPage page="trading">
      {(s) => (
        <>
          <TradingModeCard settings={s} />
          {/* A card remounts when its saved values change, so edits always start from the server state. */}
          <LimitsCard key={JSON.stringify([s.globalMaxTradeUsd, s.globalDailyCapUsd])} settings={s} />
          <GasCard key={JSON.stringify([s.gasReserve, s.gasTopUp])} settings={s} />
          <ReclaimRentCard settings={s} />
          <HistoryCard settings={s} />
        </>
      )}
    </SettingsDataPage>
  );
}

/** Buying: when stocks are bought, and the venues the engine may use. */
export function BuyingSection() {
  return (
    <SettingsDataPage page="buying">
      {(s) => (
        <>
          <PricingPolicyCard settings={s} />
          <VenuesCard settings={s} />
        </>
      )}
    </SettingsDataPage>
  );
}

/** Cross-chain: whether money may move between a strategy's own wallets on different chains, and within what bounds. */
export function CrossChainSection() {
  return <SettingsDataPage page="crossChain">{(s) => <CrossChainCard key={JSON.stringify(s.crossChain)} settings={s} />}</SettingsDataPage>;
}

/** Deposits: the age limit and the confirmations per chain (saved together), then the test tools, which save nothing. */
export function DepositsSection() {
  const t = useT();
  return (
    <SettingsDataPage page="deposits">
      {(s) => (
        <DepositsForm key={JSON.stringify([s.confirmations, s.maxDepositAgeSec])} settings={s}>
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
        </DepositsForm>
      )}
    </SettingsDataPage>
  );
}
