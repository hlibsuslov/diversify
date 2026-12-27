import { Link, useLocation } from "react-router";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isTabActive, TABS } from "./nav";

/** Desktop tabs in the top bar: soft pills, the current one filled. */
export function TopTabs({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const t = useT();
  return (
    <nav aria-label={t("nav.main")} className={cn("items-center lg:gap-1", className)}>
      {TABS.map((tab) => {
        const active = isTabActive(tab, pathname);
        return (
          <Link
            key={tab.to}
            to={tab.to}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex h-10 items-center rounded-full px-2 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:bg-foreground/10 lg:px-4 lg:text-[15px]",
              active ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {t(tab.labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}

/** Mobile: the same tabs as a bottom bar. */
export function BottomTabs() {
  const { pathname } = useLocation();
  const t = useT();
  return (
    <nav
      aria-label={t("nav.main")}
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-border/60 bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      {TABS.map((tab) => {
        const active = isTabActive(tab, pathname);
        return (
          <Link
            key={tab.to}
            to={tab.to}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium max-[400px]:text-[10px] outline-none focus-visible:bg-foreground/10",
              active ? "text-primary dark:text-foreground" : "text-muted-foreground",
            )}
          >
            <tab.icon className="size-5" aria-hidden="true" />
            {t(tab.labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}
