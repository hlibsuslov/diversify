import type { Basket, Strategy } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The amount the pot must reach before it is spent, if the strategy has one. */
export function potTarget(s: Strategy): number | null {
  return s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : s.minBatchUsd;
}

export function basketName(baskets: Basket[], id: string | null): string | undefined {
  return id ? baskets.find((b) => b.id === id)?.name : undefined;
}

type Status = "closing" | "paused" | "waiting" | "active";

/** Closed, its last buys still settling: shown instead of "paused", since it can't be turned on again. */
export const isClosing = (s: Strategy) => s.lifecycle === "closing" || s.lifecycle === "settlement_pending";

export const strategyStatus = (s: Strategy): Status => (isClosing(s) ? "closing" : !s.enabled ? "paused" : s.state.waitingReason ? "waiting" : "active");

/** The line a strategy that isn't running shows. */
export const idleLabel = (s: Strategy) => (isClosing(s) ? "strategies.close.closing" : "home.brief.paused");

const STATUS = {
  closing: { variant: "neutral", label: "strategies.cards.status.closing" },
  paused: { variant: "neutral", label: "home.brief.paused" },
  waiting: { variant: "info", label: "strategies.cards.status.waiting" },
  active: { variant: "success", label: "strategies.cards.status.active" },
} as const;

/** Paused, waiting or active, as a small pill with a dot. */
export function StatusPill({ strategy, className }: { strategy: Strategy; className?: string }) {
  const t = useT();
  const { variant, label } = STATUS[strategyStatus(strategy)];
  return (
    <Badge variant={variant} className={cn("shrink-0 gap-1.5", className)}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(label)}
    </Badge>
  );
}
