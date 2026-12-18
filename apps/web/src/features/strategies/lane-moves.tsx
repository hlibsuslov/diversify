import { Link } from "react-router";
import { InfoIcon, RouteIcon, TriangleAlertIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import { useSettings } from "@/hooks/use-settings";
import { formatPct, formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { laneMoveGate } from "./lane-gate";

/**
 * One line under "Pot by chain": whether money owed between the strategy's chains can move now, and if not, which switch holds it, with
 * a link to it. Reads only: the switches are the owner's, in Settings › Cross-chain. Nothing for a strategy on one chain.
 */
export function LaneMoves({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const settings = useSettings();
  if (strategy.state.lanes.length === 0 || !settings.data) return null;
  const s = settings.data;
  const gate = laneMoveGate(s);
  const cc = s.crossChain;
  const pct = cc.maxBridgeFeePct;
  const fee = formatPct(pct, { digits: Number.isInteger(pct) ? 0 : Number.isInteger(pct * 10) ? 1 : 2 });
  const held = gate === "off" || gate === "lanesOff" || gate === "stopped";
  const Icon = gate === "stopped" ? TriangleAlertIcon : held ? InfoIcon : RouteIcon;
  return (
    <p data-testid="lane-moves" className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex min-w-0 items-start gap-1.5">
        <Icon aria-hidden="true" className={gate === "stopped" ? "mt-px size-3.5 shrink-0 text-warning" : "mt-px size-3.5 shrink-0"} />
        <span>
          {gate === "live"
            ? t("strategies.laneMoves.live", { fee, inTransit: formatUsdWhole(cc.maxInTransitUsd), daily: formatUsdWhole(cc.dailyTransferUsd) })
            : gate === "paper"
              ? t("strategies.laneMoves.paper", { fee })
              : t(`strategies.laneMoves.${gate}`)}
        </span>
      </span>
      {gate !== "stopped" && (
        <Link
          to="/settings#cross-chain"
          className="rounded-sm font-medium text-foreground underline-offset-3 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {t("strategies.laneMoves.settings")}
        </Link>
      )}
    </p>
  );
}
