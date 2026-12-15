import { FlaskConicalIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Whether an operation moves real money, in a small label that never reads as anything else: LIVE with a red dot and "Real funds",
 * PAPER with a flask and "Simulation". Words carry the meaning; the colour only backs them up.
 */
export function ModeIndicator({ live, className }: { live: boolean; className?: string }) {
  const t = useT();
  return (
    <span
      data-mode={live ? "live" : "paper"}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap",
        live ? "border-danger/30 text-foreground" : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {live ? <span aria-hidden="true" className="size-1.5 rounded-full bg-danger" /> : <FlaskConicalIcon className="size-3" aria-hidden="true" />}
      <span className={cn("font-semibold tracking-wider", live && "text-danger")}>{live ? t("mode.live") : t("mode.paper")}</span>
      <span aria-hidden="true" className="text-muted-foreground">
        ·
      </span>
      <span>{live ? t("modeIndicator.realFunds") : t("modeIndicator.simulation")}</span>
    </span>
  );
}
