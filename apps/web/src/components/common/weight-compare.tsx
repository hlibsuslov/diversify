import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface Props {
  /** Basis points. */
  targetBps: number | null;
  currentBps: number | null;
  /** Greyed bar: a holding that is no longer part of the basket. */
  muted?: boolean;
  className?: string;
}

/** Filled bar = what you hold now; tick = where the target weight is. */
export function WeightCompare({ targetBps, currentBps, muted = false, className }: Props) {
  const t = useT();
  const label = t("weights.compare", {
    current: currentBps === null ? t("weights.unknown") : formatPct(currentBps / 100, { digits: 1 }),
    target: targetBps === null ? t("weights.none") : formatPct(targetBps / 100, { digits: 1 }),
  });
  return (
    <div className={cn("relative h-2 rounded-full bg-muted", className)} role="img" aria-label={label}>
      {currentBps !== null && (
        <span
          className={cn("absolute inset-y-0 left-0 rounded-full", muted ? "bg-muted-foreground/50" : "bg-primary")}
          style={{ width: `${Math.min(100, currentBps / 100)}%` }}
        />
      )}
      {targetBps !== null && (
        <span className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `calc(${Math.min(100, targetBps / 100)}% - 1px)` }} />
      )}
    </div>
  );
}
