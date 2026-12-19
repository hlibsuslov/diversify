import { Link } from "react-router";
import { InfoIcon, RouteIcon, TriangleAlertIcon } from "lucide-react";
import type { Settings, Strategy } from "@diversify/shared";
import { useSettings } from "@/hooks/use-settings";
import { formatPct, formatUsdWhole } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { laneMoveGate, type LaneMoveGate } from "./lane-gate";

type T = ReturnType<typeof useT>;

/** A fee limit as set: 0.5% stays 0.5%, 0.25% keeps both decimals. */
function feeText(pct: number): string {
  return formatPct(pct, { digits: Number.isInteger(pct) ? 0 : Number.isInteger(pct * 10) ? 1 : 2 });
}

/** The words of the line for one gate, with the limits where moves can start. */
function gateText(gate: LaneMoveGate, cc: Settings["crossChain"], t: T): string {
  const fee = feeText(cc.maxBridgeFeePct);
  switch (gate) {
    case "live":
      return t("strategies.laneMoves.live", { fee, inTransit: formatUsdWhole(cc.maxInTransitUsd), daily: formatUsdWhole(cc.dailyTransferUsd) });
    case "paper":
      return t("strategies.laneMoves.paper", { fee });
    case "off":
    case "lanesOff":
    case "stopped":
    case "strategyOff":
    case "inactive":
      return t(`strategies.laneMoves.${gate}`);
    default: {
      const never: never = gate;
      return never;
    }
  }
}

/**
 * One line under "Pot by chain": whether money owed between the strategy's chains can move now, and if not, what holds it, with a link
 * to the switches where they are the reason. Reads only: the switches are the owner's, in Settings › Cross-chain. Nothing for a
 * strategy on one chain.
 */
export function LaneMoves({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const settings = useSettings();
  if (strategy.lanes.length === 0 || !settings.data) return null;
  const gate = laneMoveGate(settings.data, strategy.lifecycle === "active", strategy.laneTransfers !== false);
  const Icon = gate === "stopped" ? TriangleAlertIcon : gate === "live" || gate === "paper" ? RouteIcon : InfoIcon;
  return (
    <p data-testid="lane-moves" className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex min-w-0 items-start gap-1.5">
        <Icon aria-hidden="true" className={gate === "stopped" ? "mt-px size-3.5 shrink-0 text-warning" : "mt-px size-3.5 shrink-0"} />
        <span>{gateText(gate, settings.data.crossChain, t)}</span>
      </span>
      {gate !== "stopped" && gate !== "inactive" && gate !== "strategyOff" && (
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
