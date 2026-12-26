import type { Settings } from "@diversify/shared";
import { Progress } from "@/components/ui/progress";
import { isLaneTransfer } from "@/features/activity/transfer-model";
import { useBridgeOps, useLaneCapUsage } from "@/hooks/use-bridges";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { SettingsRow } from "./settings-section";

function Meter({ label, used, cap }: { label: string; used: number; cap: number }) {
  const t = useT();
  const text = t("settings.crossChain.usageOf", { used: formatUsd(used), cap: formatUsd(cap) });
  const pct = cap > 0 ? Math.min(100, (used / cap) * 100) : used > 0 ? 100 : 0;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">{text}</span>
      </div>
      <Progress value={pct} aria-label={`${label}: ${text}`} />
    </div>
  );
}

/**
 * Beside the two caps: how much of each the engine's live lane transfers use now, against the saved values. The sums
 * are the server's own, the ones it checks the caps with. Nothing is shown until they are known, or before a strategy moves money or the
 * switch is on.
 */
export function TransferUsage({ settings }: { settings: Settings["crossChain"] }) {
  const t = useT();
  const bridges = useBridgeOps();
  const usage = useLaneCapUsage().data;
  if (!usage || !(settings.autoLanes || bridges.data?.some(isLaneTransfer))) return null;
  return (
    <SettingsRow label={t("settings.crossChain.usage")}>
      <div className="flex w-full min-w-0 flex-col gap-3 sm:w-80">
        <Meter label={t("settings.crossChain.usageInTransit")} used={usage.inTransitUsd} cap={settings.maxInTransitUsd} />
        <Meter label={t("settings.crossChain.usageToday")} used={usage.todayUsd} cap={settings.dailyTransferUsd} />
      </div>
    </SettingsRow>
  );
}
