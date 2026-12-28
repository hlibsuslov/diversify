import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Where the tooltip goes under the bars: closer to the top of the window than this, it would slide under the top bar. */
const TOP_ROOM = 170;
const TICKS = 4;

/** Up to four bars to name, the first and the last among them, as evenly apart as they can be. */
function ticksOf(count: number): number[] {
  const n = Math.min(TICKS, count);
  return n < 2 ? [0] : Array.from({ length: n }, (_, i) => Math.round((i * (count - 1)) / (n - 1)));
}

/**
 * The purchases as bars, without axes or a grid; an interval without any keeps its place. Point at a bar, tap it, or focus the chart and use
 * the arrow keys, Home and End to read it. `summary` is what a screen reader hears for the chart, `describe` what it hears for a bar.
 */
export function PurchaseBars({
  values,
  summary,
  tick,
  tip,
  describe,
  className,
}: {
  values: readonly number[];
  summary: string;
  tick: (index: number) => string;
  tip: (index: number) => ReactNode;
  describe: (index: number) => string;
  className?: string;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [below, setBelow] = useState(false);
  const [spoken, setSpoken] = useState("");
  const n = values.length;
  const max = Math.max(...values);
  const centre = (i: number) => ((i + 0.5) / n) * 100;

  const show = (i: number) => {
    setBelow((plot.current?.getBoundingClientRect().top ?? 0) < TOP_ROOM);
    setActive(Math.min(n - 1, Math.max(0, i)));
  };
  const pick = (clientX: number) => {
    const rect = plot.current?.getBoundingClientRect();
    if (rect?.width) show(Math.floor(((clientX - rect.left) / rect.width) * n));
  };
  const dismiss = () => {
    setActive(null);
    setSpoken("");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = active ?? n - 1;
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: n - 1 }[e.key];
    if (to !== undefined) {
      const i = Math.min(n - 1, Math.max(0, to));
      show(i);
      setSpoken(describe(i));
    } else if (e.key === "Escape" && active !== null) dismiss();
    else return;
    e.preventDefault();
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div
        ref={plot}
        role="img"
        aria-label={summary}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is read bar by bar with the arrow keys.
        tabIndex={0}
        className="relative flex h-20 touch-pan-y items-end rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-offset-4 focus-visible:ring-offset-card"
        onPointerDown={(e) => {
          if (e.pointerType === "touch") e.currentTarget.focus({ preventScroll: true });
          pick(e.clientX);
        }}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") dismiss();
        }}
        onPointerCancel={dismiss}
        onFocus={() => {
          if (active === null) show(n - 1);
        }}
        onBlur={dismiss}
        onKeyDown={onKeyDown}
      >
        {values.map((value, i) => (
          <span key={i} aria-hidden="true" data-slot="bar" data-active={i === active || undefined} className="group flex h-full min-w-0 flex-1 items-end">
            <span
              className={cn(
                "mx-auto w-[72%] max-w-8 rounded-t-md",
                active === null && i === n - 1 && value > 0 && "bg-chart-1!",
                value > 0
                  ? "min-h-0.5 bg-chart-1/40 dark:bg-chart-1/75 dark:group-data-active:bg-chart-1 group-data-active:bg-chart-1"
                  : "h-0.5 rounded-full bg-foreground/8 group-data-active:bg-foreground/25",
              )}
              style={value > 0 ? { height: `${(value / max) * 100}%` } : undefined}
            />
          </span>
        ))}
        {active !== null && (
          <div
            data-slot="bar-tooltip"
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute z-10 w-max max-w-full rounded-lg bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/5",
              below ? "top-full mt-2" : "bottom-full mb-2",
            )}
            // Moved back by its share of the way, it never leaves the chart: at the left end by nothing, at the right end by its whole width.
            style={{ left: `${centre(active)}%`, transform: `translateX(-${centre(active)}%)` }}
          >
            {tip(active)}
          </div>
        )}
        <span aria-live="polite" className="sr-only">
          {spoken}
        </span>
      </div>
      <div aria-hidden="true" className="relative h-4 text-xs text-muted-foreground">
        {ticksOf(n).map((i) => (
          <span
            key={i}
            className="absolute w-16 -translate-x-1/2 text-center whitespace-nowrap first:text-left last:text-right only:text-center"
            style={{ left: `clamp(2rem, ${centre(i)}%, 100% - 2rem)` }}
          >
            {tick(i)}
          </span>
        ))}
      </div>
    </div>
  );
}
