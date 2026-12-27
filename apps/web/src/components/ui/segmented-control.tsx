"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";

/**
 * The look of a segmented control, apart from its behaviour, so a menu can wear it on its own radio items (account menu).
 * The track scrolls sideways when its segments do not fit; the keyboard's place is a tint (a thin underline on the chosen one), not a frame.
 */
const segmentedTrack = cva(
  "relative isolate inline-flex max-w-full min-w-0 shrink-0 items-stretch overflow-x-auto rounded-lg bg-foreground/6 p-[2px] [scrollbar-width:none]",
  {
    variants: { width: { content: "w-fit", full: "w-full" } },
    defaultVariants: { width: "content" },
  },
);

/** Heights are the segment's: the track adds 2 px on each side, which lands on the control scale (32 / 36 / 40). */
const segment = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap text-muted-foreground transition-colors duration-200 outline-none select-none",
    "hover:text-foreground aria-checked:text-foreground decoration-foreground/50 underline-offset-4 focus-visible:text-foreground aria-checked:focus-visible:underline not-aria-checked:focus-visible:bg-foreground/8",
    "disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      size: {
        sm: "h-[28px] min-w-[32px] text-[0.8rem] pointer-coarse:h-[36px]",
        default: "h-[32px] min-w-[36px] text-sm pointer-coarse:h-[36px]",
        lg: "h-[36px] min-w-[40px] text-sm",
        xl: "h-[40px] min-w-[44px] text-sm pointer-coarse:h-[44px]",
      },
      // Full width: equal segments, and a longer label takes more only when an equal share is too narrow for it.
      width: { content: "px-3", full: "min-w-fit flex-1 px-1 sm:px-3" },
    },
    defaultVariants: { size: "lg", width: "content" },
  },
);

type SegmentLook = VariantProps<typeof segment>;

/**
 * The tile behind the chosen segment. It measures the checked item of its parent and glides there when the choice changes;
 * a resize, a new label or the first paint moves it at once. Put it first in the track.
 */
function SegmentedIndicator() {
  const ref = useRef<HTMLSpanElement>(null);
  const placed = useRef<{ item: Element; box: string } | null>(null);

  const place = useCallback(() => {
    const tile = ref.current;
    const track = tile?.parentElement;
    if (!tile || !track) return;
    const item = track.querySelector<HTMLElement>(':scope > [aria-checked="true"]');
    // Hidden (a closed panel) or nothing chosen: no tile, and the next one appears in place instead of flying in.
    if (!item || item.offsetWidth === 0) {
      tile.style.opacity = "0";
      placed.current = null;
      return;
    }
    const box = [item.offsetLeft, item.offsetTop, item.offsetWidth, item.offsetHeight].join();
    const last = placed.current;
    if (last?.item === item && last.box === box) return;
    placed.current = { item, box };
    tile.style.transitionProperty = last && last.item !== item ? "" : "none";
    tile.style.opacity = "1";
    tile.style.translate = `${item.offsetLeft}px ${item.offsetTop}px`;
    tile.style.width = `${item.offsetWidth}px`;
    tile.style.height = `${item.offsetHeight}px`;
    if (last?.item === item) return;
    const end = item.offsetLeft + item.offsetWidth;
    if (item.offsetLeft < track.scrollLeft) track.scrollLeft = item.offsetLeft - 2;
    else if (end > track.scrollLeft + track.clientWidth) track.scrollLeft = end + 2 - track.clientWidth;
  }, []);

  // Every render: the choice, the labels or the set of segments may have changed.
  useLayoutEffect(place);
  useEffect(() => {
    const track = ref.current?.parentElement;
    if (!track) return;
    const observer = new ResizeObserver(place);
    for (const el of [track, ...track.children]) if (el !== ref.current) observer.observe(el);
    return () => observer.disconnect();
  }, [place]);

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-slot="segmented-control-indicator"
      // The transparent outline is drawn by forced-colors mode, which drops the fill.
      className="pointer-events-none absolute top-0 left-0 -z-10 rounded-md bg-card opacity-0 outline -outline-offset-1 outline-transparent transition-[translate,width,height] duration-200 ease-out dark:bg-foreground/14"
    />
  );
}

const LookContext = createContext<SegmentLook>({});

/**
 * One choice out of a few short options that switches a view or a mode (Value / Profit, 7D / 30D). Radio semantics: arrows move
 * between segments, Space or Enter picks one, and the choice can't be cleared by pressing it again. For filters that can hold
 * several values, or a long list of chips that wraps, use ToggleGroup.
 * `size`: sm 32 over a chart or a table, default 36 beside a default select, lg 40 in forms (the default), xl 44 beside 44 px
 * fields in a dialog (48 on touch).
 * `width`: "content", or "full" for equal segments across the container; `className="sm:w-fit"` limits that to phones.
 */
function SegmentedControl({
  className,
  size = "lg",
  width = "content",
  onValueChange,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ToggleGroupPrimitive.Root>, "type" | "value" | "defaultValue" | "onValueChange"> & {
  size?: SegmentLook["size"];
  width?: SegmentLook["width"];
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      data-slot="segmented-control"
      onValueChange={(next) => next && onValueChange(next)}
      className={cn(segmentedTrack({ width }), className)}
      {...props}
    >
      <SegmentedIndicator />
      <LookContext value={{ size, width }}>{children}</LookContext>
    </ToggleGroupPrimitive.Root>
  );
}

function SegmentedControlItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return <ToggleGroupPrimitive.Item data-slot="segmented-control-item" className={cn(segment(useContext(LookContext)), className)} {...props} />;
}

export { SegmentedControl, SegmentedControlItem, SegmentedIndicator, segment, segmentedTrack };
