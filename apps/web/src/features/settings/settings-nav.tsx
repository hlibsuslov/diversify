import { useEffect, useRef, type ComponentType, type SVGProps } from "react";
import { NavLink, useLocation } from "react-router";
import { ArrowLeftRightIcon, ArrowUpRightIcon, BellIcon, CableIcon, DatabaseIcon, PlugZapIcon, ShieldCheckIcon, UserRoundIcon, WrenchIcon } from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface SettingsPageItem {
  to: string;
  label: MessageKey;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  end?: boolean;
  /** Lives on another page; the arrow says so. */
  leaves?: boolean;
}

/** The settings pages in nav order. The page header reads its icon from here too. */
export const SETTINGS_PAGES: SettingsPageItem[] = [
  { to: "/settings/account", label: "settings.nav.account", icon: UserRoundIcon },
  { to: "/settings", label: "settings.nav.general", icon: ArrowLeftRightIcon, end: true },
  { to: "/settings/notifications", label: "settings.nav.notifications", icon: BellIcon },
  { to: "/settings/integrations", label: "settings.nav.integrations", icon: PlugZapIcon },
  { to: "/settings/connections", label: "settings.connections.nav", icon: CableIcon },
  { to: "/settings/sources", label: "settings.sources.nav", icon: DatabaseIcon },
  { to: "/wallets/security", label: "settings.nav.security", icon: ShieldCheckIcon, leaves: true },
  { to: "/settings/advanced", label: "settings.nav.advanced", icon: WrenchIcon },
];

/** Left list on desktop, a horizontally scrollable tab bar under the header on phones. One element, two layouts. */
export function SettingsNav() {
  const t = useT();
  const { pathname } = useLocation();
  const list = useRef<HTMLUListElement>(null);

  // On a phone the active tab may sit off-screen; bring it to the middle.
  useEffect(() => {
    const el = list.current;
    const active = el?.querySelector<HTMLElement>("[aria-current='page']");
    if (el && active) el.scrollLeft = active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2;
  }, [pathname]);

  return (
    <nav
      aria-label={t("settings.nav.label")}
      className="sticky top-16 z-20 -mx-4 border-b border-border/60 bg-background/90 px-4 backdrop-blur-md sm:-mx-6 sm:px-6 lg:top-24 lg:mx-0 lg:self-start lg:border-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none"
    >
      <ul ref={list} className="flex gap-1 overflow-x-auto py-2 [scrollbar-width:none] lg:flex-col lg:overflow-visible lg:py-0 [&::-webkit-scrollbar]:hidden">
        {SETTINGS_PAGES.map(({ to, label, icon: Icon, end, leaves }) => (
          <li key={to} className="shrink-0">
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex h-10 items-center gap-2.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
                  isActive ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon className={cn("size-[1.125rem] shrink-0", isActive && "text-primary")} aria-hidden="true" />
                  {t(label)}
                  {leaves && <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-60 lg:ml-auto" aria-hidden="true" />}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
