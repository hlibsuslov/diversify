import type { ComponentType, SVGProps } from "react";
import { ActivityIcon, ChartNoAxesCombinedIcon, HouseIcon, RepeatIcon, SettingsIcon, WalletIcon } from "lucide-react";
import type { MessageKey } from "@/lib/i18n";

export interface Tab {
  to: string;
  labelKey: MessageKey;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  end?: boolean;
}

/** The six sections of the panel. Everything else lives inside one of them. */
export const TABS: Tab[] = [
  { to: "/", labelKey: "nav.home", icon: HouseIcon, end: true },
  { to: "/portfolio", labelKey: "nav.portfolio", icon: ChartNoAxesCombinedIcon },
  { to: "/strategies", labelKey: "nav.strategies", icon: RepeatIcon },
  { to: "/wallets", labelKey: "nav.wallets", icon: WalletIcon },
  { to: "/activity", labelKey: "nav.activity", icon: ActivityIcon },
  { to: "/settings", labelKey: "nav.settings", icon: SettingsIcon },
];

export const isTabActive = (tab: Tab, pathname: string) => (tab.end ? pathname === tab.to : pathname === tab.to || pathname.startsWith(`${tab.to}/`));
