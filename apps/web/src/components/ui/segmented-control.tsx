"use client";

import { createContext, useContext } from "react";
import type * as React from "react";
import { cn } from "cn";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";

type SegmentSize = "sm" | "default" | "lg" | "xl";

const TRACK: Record<SegmentSize, string> = {
  sm: "h-control-dense",
  default: "h-control-compact",
  lg: "h-control-regular",
  xl: "h-control-prominent",
};

const SizeContext = createContext<SegmentSize>("lg");

/**
 * One choice out of two to four short options that switch a view or a mode (Single / Multiple / All). The chosen segment is a
 * raised tile with an outline and a shadow, so it reads without colour (same weight, so nothing shifts); arrows move between segments, Space or Enter picks one.
 * The choice can't be cleared by pressing it again. For filters that can hold several values use ToggleGroup instead.
 * Default height 40 (lg); sm 32 and default 36 for dense toolbars; xl 48 for a primary choice at the top of a card.
 * Set the height with `size` only: segments stretch to the track, so a height class on a segment makes it spill out.
 */
function SegmentedControl({
  className,
  size = "lg",
  value,
  onValueChange,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ToggleGroupPrimitive.Root>, "type" | "value" | "defaultValue" | "onValueChange"> & {
  size?: SegmentSize;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      data-slot="segmented-control"
      data-size={size}
      value={value}
      onValueChange={(next) => next && onValueChange(next)}
      className={cn("inline-flex w-fit items-stretch gap-0.5 rounded-lg border bg-muted p-[3px] dark:bg-input/30", TRACK[size], className)}
      {...props}
    >
      <SizeContext value={size}>{children}</SizeContext>
    </ToggleGroupPrimitive.Root>
  );
}

function SegmentedControlItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  const size = useContext(SizeContext);
  return (
    <ToggleGroupPrimitive.Item
      data-slot="segmented-control-item"
      className={cn(
        "inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-[color,background-color,box-shadow] outline-none select-none",
        "hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
        "data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-[0_0_0_1px_var(--border),0_1px_2px_rgb(0_0_0/0.08)] dark:data-[state=on]:bg-accent",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        size === "sm" && "px-2.5 text-[0.8rem]",
        className,
      )}
      {...props}
    />
  );
}

export { SegmentedControl, SegmentedControlItem };
