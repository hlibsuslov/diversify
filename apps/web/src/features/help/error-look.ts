import type { ComponentType, SVGProps } from "react";
import {
  ArrowLeftRightIcon,
  CalendarClockIcon,
  CircleHelpIcon,
  CloudOffIcon,
  FlaskConicalOffIcon,
  FuelIcon,
  GaugeIcon,
  HourglassIcon,
  KeyRoundIcon,
  RouteOffIcon,
  ShieldAlertIcon,
  WalletIcon,
  WavesIcon,
  WifiOffIcon,
} from "lucide-react";
import type { ErrorFamily, ErrorFix } from "@diversify/shared";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** One icon per kind of trouble (docs/design/error-display.md). */
export const FAMILY_ICON: Record<ErrorFamily, Icon> = {
  route: RouteOffIcon,
  liquidity: WavesIcon,
  market: CalendarClockIcon,
  reverted: FlaskConicalOffIcon,
  safety: ShieldAlertIcon,
  funds: WalletIcon,
  fees: FuelIcon,
  limit: GaugeIcon,
  access: KeyRoundIcon,
  bridge: ArrowLeftRightIcon,
  network: WifiOffIcon,
  rate_limit: HourglassIcon,
  provider: CloudOffIcon,
  unknown: CircleHelpIcon,
};

/** Where in the panel each kind of fix is made. */
export const FIX_ROUTE: Record<ErrorFix, string> = {
  rpc: "/settings/sources#rpc",
  connections: "/settings/connections",
  cross_chain: "/settings#cross-chain",
  trading_mode: "/settings#trading-mode",
  strategy: "/strategies",
  basket: "/strategies/baskets",
  wallets: "/wallets",
  destinations: "/wallets/destinations",
  vault: "/wallets/security",
};
