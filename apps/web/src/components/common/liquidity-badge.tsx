import type { ComponentProps } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { LiquidityView, LookupState } from "@/hooks/use-liquidity";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LIQUIDITY_DOT } from "./liquidity-chip";
import { badgeText, chipLabel, lookupChipModel, type ChipTone } from "./liquidity-chip-model";

/** Not `bg-muted`: that is the row the keyboard is on. */
const NO_GRADE = "bg-foreground/7 text-muted-foreground";

/** The capsule's tint. No grade is always the neutral one: nothing is claimed, so it can't look like a low grade. */
const TINT: Record<ChipTone, string> = {
  deep: "bg-success-soft text-success",
  ok: "bg-success-soft text-success",
  thin: "bg-warning-soft text-warning",
  none: "bg-danger-soft text-danger",
  closed: "bg-info-soft text-info",
  unknown: NO_GRADE,
  measuring: NO_GRADE,
  stale: NO_GRADE,
  beyond: NO_GRADE,
  between: NO_GRADE,
  failed: NO_GRADE,
};

/**
 * A token's liquidity in a list: a dot and one short word, pressed for the details (`useLiquidityDetails`). The word carries the
 * meaning, the colour repeats it. The capsule stays small; the area that takes a finger is 44 px.
 */
export function LiquidityBadge({
  symbol,
  profile,
  state,
  className,
  ...props
}: { symbol: string; profile: LiquidityView | undefined; state: LookupState } & Omit<ComponentProps<"button">, "children">) {
  const t = useT();
  if (state === "loading") return <Skeleton aria-hidden="true" className={cn("h-6 w-16 rounded-full", className)} />;
  const model = lookupChipModel(profile, state);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={t("liquidity.details.open", { symbol, label: chipLabel(model, t) })}
      className={cn(
        "relative inline-flex h-6 w-fit shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs font-medium whitespace-nowrap outline-none",
        "after:absolute after:top-1/2 after:left-1/2 after:h-11 after:w-full after:min-w-11 after:-translate-1/2",
        "hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring dark:hover:brightness-110",
        TINT[model.tone],
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", LIQUIDITY_DOT[model.tone], model.refreshing && "animate-pulse motion-reduce:animate-none")}
      />
      {badgeText(model, t)}
    </button>
  );
}
