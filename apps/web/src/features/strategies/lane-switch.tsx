import { useId } from "react";
import { toast } from "sonner";
import type { Strategy } from "@diversify/shared";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useLaneTransfers } from "@/hooks/use-strategies";
import { useT } from "@/lib/i18n";

/**
 * "Moves between chains" for one strategy with lanes (ADR 0005): the owner's switch, saved at once (not part of the settings draft).
 * The global switches in Settings › Cross-chain still apply. Nothing for a strategy on one chain.
 */
export function LaneTransfersSwitch({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const id = useId();
  const toggle = useLaneTransfers();
  if (strategy.lanes.length === 0) return null;
  const checked = toggle.isPending && toggle.variables ? toggle.variables.on : strategy.laneTransfers !== false;
  return (
    <div className="flex items-start justify-between gap-4 border-t border-border/70 pt-4" data-testid="lane-transfers-switch">
      <div className="flex min-w-0 flex-col gap-1">
        <FieldLabel htmlFor={id}>{t("strategies.laneSwitch.label")}</FieldLabel>
        <FieldDescription>{t("strategies.laneSwitch.help")}</FieldDescription>
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={toggle.isPending}
        onCheckedChange={(on) =>
          toggle.mutateAsync({ id: strategy.id, on }).then(
            () => toast.success(t(on ? "strategies.laneSwitch.on" : "strategies.laneSwitch.off")),
            () => undefined,
          )
        }
      />
    </div>
  );
}
