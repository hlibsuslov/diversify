import { Link, Outlet, useLocation } from "react-router";
import { PageBoundary } from "@/components/common/page-boundary";
import { useSettings } from "@/hooks/use-settings";
import { LiveNotifications } from "@/features/live/live-notifications";
import { useLiveStream } from "@/hooks/use-live-stream";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./account-menu";
import { PrivacyToggle } from "./privacy-toggle";
import { FRAME } from "./frame";
import { KillBanner } from "./kill-switch";
import { LogoMark } from "./logo";
import { BottomTabs, TopTabs } from "./top-nav";

export function AppShell() {
  useLiveStream();
  const { data: settings } = useSettings();
  const { pathname } = useLocation();
  const t = useT();
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground outline-none focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:bg-primary/85"
      >
        {t("shell.skipToContent")}
      </a>
      {settings?.tradingMode === "live" && <div className="h-1 shrink-0 bg-destructive" aria-hidden="true" />}
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/85 backdrop-blur-md">
        {/* Logo left, tabs truly centered, account actions right. On phones the tabs move to the bottom bar. */}
        <div className={cn(FRAME, "grid h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]")}>
          <Link
            to="/"
            aria-label={t("shell.homeLabel")}
            className="-ml-2 flex items-center justify-self-start rounded-lg px-2 py-1.5 outline-none focus-visible:bg-foreground/10"
          >
            <LogoMark className="h-10" />
          </Link>
          <TopTabs className="hidden md:flex" />
          <div className="flex items-center justify-end gap-1">
            <PrivacyToggle />
            <AccountMenu />
          </div>
        </div>
      </header>
      {settings?.killSwitch && <KillBanner />}
      <main id="main" tabIndex={-1} className={cn(FRAME, "flex min-w-0 flex-1 flex-col gap-6 pt-6 pb-28 outline-none md:gap-8 md:pt-10 md:pb-16")}>
        <PageBoundary at={pathname}>
          <Outlet />
        </PageBoundary>
      </main>
      <BottomTabs />
      <LiveNotifications />
    </div>
  );
}
