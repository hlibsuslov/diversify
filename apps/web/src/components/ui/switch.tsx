"use client";

import type * as React from "react";
import { cn } from "cn";
import { Switch as SwitchPrimitive } from "radix-ui";

/*
 * A switch that reads without colour: a bordered track you can see on any surface, a white thumb with its own outline and a
 * soft shadow, and the same 2 px gap on both sides. The thumb travels (track width - track height), so it lands exactly
 * in either end whatever the size. Sizes: default 44 × 26, sm 32 × 20 (dense lists). The hit area reaches 44 px in height.
 * Name it (a <label htmlFor> or aria-label) and, for a state that matters, also say it in words beside it.
 */
function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border p-[2px] transition-colors outline-none",
        "data-[size=default]:h-[26px] data-[size=default]:w-[44px] data-[size=sm]:h-[20px] data-[size=sm]:w-[32px]",
        // The pointer target: at least 44 px tall without covering a neighbour across.
        "after:absolute after:-inset-x-1 data-[size=default]:after:-inset-y-[9px] data-[size=sm]:after:-inset-y-3",
        "data-unchecked:border-muted-foreground/70 data-unchecked:bg-input/70 dark:data-unchecked:border-muted-foreground/60 dark:data-unchecked:bg-input/60",
        "data-checked:border-primary data-checked:bg-primary",
        "hover:data-unchecked:bg-input dark:hover:data-unchecked:bg-input hover:data-checked:bg-primary/90",
        "focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block shrink-0 rounded-full transition-transform duration-150 ease-out group-data-[size=default]/switch:size-[20px] group-data-[size=sm]/switch:size-[14px]",
          "bg-white shadow-[0_0_0_1px_color-mix(in_oklch,var(--muted-foreground)_55%,transparent),0_1px_2px_rgb(0_0_0/0.18)] dark:data-unchecked:bg-foreground dark:data-checked:bg-primary-foreground",
          "data-checked:shadow-[0_0_0_1px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.25)]",
          "data-unchecked:translate-x-0 group-data-[size=default]/switch:data-checked:translate-x-[18px] group-data-[size=sm]/switch:data-checked:translate-x-[12px]",
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
