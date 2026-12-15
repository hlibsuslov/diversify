import type { ReactNode } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleXIcon,
  ClockIcon,
  CoinsIcon,
  LoaderCircleIcon,
  PauseIcon,
  CircleDashedIcon,
  type LucideIcon,
} from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The states money and strategies go through, one look each across the panel. */
export type FinancialState =
  | "ready"
  | "active"
  | "paused"
  | "waiting"
  | "accumulating"
  | "processing"
  | "confirming"
  | "completed"
  | "partial"
  | "attention"
  | "failed";

type Tone = "success" | "info" | "muted" | "warning" | "danger" | "primary";

const LOOK: Record<FinancialState, { icon: LucideIcon; tone: Tone; spin?: boolean; label: MessageKey }> = {
  ready: { icon: CircleCheckIcon, tone: "success", label: "financialStatus.ready" },
  active: { icon: CircleDotIcon, tone: "success", label: "financialStatus.active" },
  paused: { icon: PauseIcon, tone: "muted", label: "financialStatus.paused" },
  // Waiting for the market, a deposit or a bigger pot is normal: calm blue or grey, never the colours of a problem.
  waiting: { icon: ClockIcon, tone: "info", label: "financialStatus.waiting" },
  accumulating: { icon: CoinsIcon, tone: "info", label: "financialStatus.accumulating" },
  processing: { icon: LoaderCircleIcon, tone: "primary", spin: true, label: "financialStatus.processing" },
  confirming: { icon: LoaderCircleIcon, tone: "info", spin: true, label: "financialStatus.confirming" },
  completed: { icon: CircleCheckIcon, tone: "success", label: "financialStatus.completed" },
  partial: { icon: CircleDashedIcon, tone: "warning", label: "financialStatus.partial" },
  attention: { icon: CircleAlertIcon, tone: "warning", label: "financialStatus.attention" },
  failed: { icon: CircleXIcon, tone: "danger", label: "financialStatus.failed" },
};

const ICON_TONE: Record<Tone, string> = {
  success: "text-success",
  info: "text-info",
  muted: "text-muted-foreground",
  warning: "text-warning",
  danger: "text-danger",
  primary: "text-primary",
};

export const financialTone = (state: FinancialState): Tone => LOOK[state].tone;

/**
 * A status as an icon and a short word: the icon takes the colour, the word stays readable, so the state never hangs on colour
 * alone. `children` replaces the default word ("3 waiting", "Market closed").
 */
export function FinancialStatus({ state, children, className }: { state: FinancialState; children?: ReactNode; className?: string }) {
  const t = useT();
  const look = LOOK[state];
  const Icon = look.icon;
  return (
    <span data-state={state} className={cn("inline-flex min-w-0 items-center gap-1.5 text-sm font-medium", className)}>
      <Icon
        aria-hidden="true"
        className={cn("size-4 shrink-0 transition-colors duration-200", ICON_TONE[look.tone], look.spin && "motion-safe:animate-spin")}
      />
      <span className="truncate">{children ?? t(look.label)}</span>
    </span>
  );
}
