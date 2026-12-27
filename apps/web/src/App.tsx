import { useMediaQuery } from "@/hooks/use-media-query";
import { lazy, Suspense } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AppShell } from "@/components/layout/app-shell";
import { PageBoundary } from "@/components/common/page-boundary";
import { ErrorState } from "@/components/common/states";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthLayout, FullscreenLoader } from "@/features/auth/auth-layout";
import { SignInPage } from "@/features/auth/sign-in-page";
import { VaultGate } from "@/features/auth/vault-gate";
import { SourcesProvider } from "@/features/settings/sources-provider";
import { StrategiesSection } from "@/features/strategies/strategies-section";
import { useSession } from "@/hooks/use-session";
import { I18nProvider, useT } from "@/lib/i18n";
import { pageFile } from "@/lib/page-file";
import { queryClient } from "@/lib/query-client";
import { ThemeProvider } from "@/lib/theme";
import { LoadingRows } from "@/components/common/states";

const HomePage = lazy(() => pageFile(() => import("@/features/home/home-page")));
const PortfolioPage = lazy(() => pageFile(() => import("@/features/portfolio/portfolio-page")));
const StrategyListPage = lazy(() => pageFile(() => import("@/features/strategies/strategy-list-page")));
const BasketsPage = lazy(() => pageFile(() => import("@/features/baskets/baskets-page")));
const TokensPage = lazy(() => pageFile(() => import("@/features/tokens/tokens-page")));
const WalletsPage = lazy(() => pageFile(() => import("@/features/wallets/wallets-page")));
const DestinationsPage = lazy(() => pageFile(() => import("@/features/wallets/destinations-page")));
const SecurityPage = lazy(() => pageFile(() => import("@/features/wallets/security/security-page")));
const ActivityPage = lazy(() => pageFile(() => import("@/features/activity/activity-page")));
const SettingsShell = lazy(() => pageFile(() => import("@/features/settings/settings-shell")));
const OverviewSection = lazy(() => pageFile(() => import("@/features/settings/overview-section")));
const TradingSection = lazy(() => pageFile(() => import("@/features/settings/trading-section").then((m) => ({ default: m.TradingSection }))));
const BuyingSection = lazy(() => pageFile(() => import("@/features/settings/trading-section").then((m) => ({ default: m.BuyingSection }))));
const CrossChainSection = lazy(() => pageFile(() => import("@/features/settings/trading-section").then((m) => ({ default: m.CrossChainSection }))));
const DepositsSection = lazy(() => pageFile(() => import("@/features/settings/trading-section").then((m) => ({ default: m.DepositsSection }))));
const SecuritySection = lazy(() => pageFile(() => import("@/features/settings/security-section")));
const NotificationsSection = lazy(() => pageFile(() => import("@/features/settings/notifications-section")));
const IntegrationsSection = lazy(() => pageFile(() => import("@/features/settings/integrations-section")));
const SourcesSection = lazy(() => pageFile(() => import("@/features/settings/sources-section")));
const ConnectionsSection = lazy(() => pageFile(() => import("@/features/settings/connections-section")));
const AccountSection = lazy(() => pageFile(() => import("@/features/settings/account-section")));
const HelpPage = lazy(() => pageFile(() => import("@/features/help/help-page")));

function AppRoutes() {
  return (
    <Suspense fallback={<LoadingRows rows={8} className="p-4 md:p-6" />}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="portfolio" element={<PortfolioPage />} />
          <Route path="strategies" element={<StrategiesSection />}>
            <Route index element={<StrategyListPage />} />
            <Route path="baskets" element={<BasketsPage />} />
            <Route path="tokens" element={<TokensPage />} />
          </Route>
          <Route path="wallets" element={<WalletsPage />} />
          <Route path="wallets/destinations" element={<DestinationsPage />} />
          <Route path="wallets/security" element={<SecurityPage />} />
          <Route path="activity" element={<ActivityPage />} />
          {/* Settings: one shell (sidebar, search, leave guard). An address from before the redesign is sent on by the shell. */}
          <Route path="settings" element={<SettingsShell />}>
            <Route index element={<OverviewSection />} />
            <Route path="trading" element={<TradingSection />} />
            <Route path="buying" element={<BuyingSection />} />
            <Route path="cross-chain" element={<CrossChainSection />} />
            <Route path="deposits" element={<DepositsSection />} />
            <Route path="account" element={<AccountSection />} />
            <Route path="security" element={<SecuritySection />} />
            <Route path="integrations" element={<IntegrationsSection />} />
            <Route path="notifications" element={<NotificationsSection />} />
            <Route path="connections" element={<ConnectionsSection />} />
            <Route path="sources" element={<SourcesSection />} />
            {/* `advanced` is resolved by the shell; anything else unknown goes to the overview. */}
            <Route path="*" element={<Navigate to="/settings" replace />} />
          </Route>
          <Route path="help" element={<HelpPage />} />
          <Route path="help/:topic" element={<HelpPage />} />
          {/* Old addresses keep working. */}
          <Route path="baskets" element={<Navigate to="/strategies/baskets" replace />} />
          <Route path="tokens" element={<Navigate to="/strategies/tokens" replace />} />
          <Route path="address-book" element={<Navigate to="/wallets/destinations" replace />} />
          <Route path="keys" element={<Navigate to="/wallets/security" replace />} />
          <Route path="analytics" element={<Navigate to="/portfolio" replace />} />
          <Route path="trade" element={<Navigate to="/strategies" replace />} />
          <Route path="events" element={<Navigate to="/activity?log=1" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

/** Gate 1: session. The address stays as it is, so signing in again returns to the same page. Gate 2 (vault) lives inside VaultGate. */
function Gates() {
  const session = useSession();
  const t = useT();
  if (session.isPending) return <FullscreenLoader label={t("app.checkingSession")} />;
  // A later check that fails keeps the page, and what is typed on it: an ended session is an answer, not an error.
  if (!session.data) {
    return (
      <AuthLayout mood="away" title={t("app.cannotReach")} description={t("app.cannotReachDesc")}>
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      </AuthLayout>
    );
  }
  const { authenticated, authMode, setupRequired, ended } = session.data;
  if (!authenticated && authMode === "wallet") return <SignInPage setupRequired={setupRequired} ended={ended} />;
  return (
    <VaultGate>
      <SourcesProvider>
        <AppRoutes />
      </SourcesProvider>
    </VaultGate>
  );
}

function AppToaster() {
  const t = useT();
  // On a wide screen the top right holds page actions (Home's "Release all"), and a pop-up may stay: it goes to the bottom there.
  const wide = useMediaQuery("(min-width: 48rem)");
  return (
    <Toaster
      position={wide ? "bottom-right" : "top-right"}
      offset={{ top: 80 }}
      mobileOffset={{ top: 72 }}
      closeButton
      richColors={false}
      containerAriaLabel={t("common.notifications")}
    />
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <ThemeProvider>
          <TooltipProvider delayDuration={200}>
            <BrowserRouter>
              <PageBoundary>
                <Gates />
              </PageBoundary>
            </BrowserRouter>
            <AppToaster />
          </TooltipProvider>
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}
