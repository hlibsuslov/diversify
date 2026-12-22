import type { Basket, Strategy } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { strategyActivity } from "./overview-model";

/** The amount one pot must reach before it is spent, if the strategy has one: each chain's pot, on a strategy with lanes. */
export function laneTarget(s: Strategy): number | null {
  const floor = s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : s.minBatchUsd;
  return floor && floor > 0 ? floor : null;
}

/** The target of the strategy's pot as one sum: none with lanes, where each chain buys on its own and the sum fills nothing. */
export function potTarget(s: Strategy): number | null {
  return s.lanes.length > 0 ? null : laneTarget(s);
}

export function basketName(baskets: Basket[], id: string | null): string | undefined {
  return id ? baskets.find((b) => b.id === id)?.name : undefined;
}

type Status = "closing" | "paused" | "waiting" | "accumulating" | "active";

/** Closed, its last buys still settling: shown instead of "paused", since it can't be turned on again. */
export const isClosing = (s: Strategy) => s.lifecycle === "closing" || s.lifecycle === "settlement_pending";

/** Switched on is not the same as buying: an enabled strategy can be collecting money in its pot or waiting for a deposit. */
export const strategyStatus = (s: Strategy): Status =>
  isClosing(s) ? "closing" : strategyActivity({ enabled: s.enabled, closing: false, potUsd: s.state.potUsd ?? 0, waitingReason: s.state.waitingReason });

/** The line a strategy that isn't running shows. */
export const idleLabel = (s: Strategy) => (isClosing(s) ? "strategies.close.closing" : "home.brief.paused");

const STATUS = {
  closing: { variant: "neutral", label: "strategies.cards.status.closing" },
  paused: { variant: "neutral", label: "home.brief.paused" },
  waiting: { variant: "info", label: "strategies.cards.status.waiting" },
  accumulating: { variant: "info", label: "financialStatus.accumulating" },
  active: { variant: "success", label: "strategies.cards.status.active" },
} as const;

/** Paused, waiting, accumulating or active, as a small pill with a dot. */
export function StatusPill({ strategy, inline = false, className }: { strategy: Strategy; inline?: boolean; className?: string }) {
  const t = useT();
  const { variant, label } = STATUS[strategyStatus(strategy)];
  return (
    <Badge variant={variant} className={cn("shrink-0 gap-1.5", inline && "h-auto border-0 bg-transparent p-0 text-sm", className)}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(label)}
    </Badge>
  );
}
