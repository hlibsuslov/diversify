import { useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The small charts of Home's "Status and numbers": a trend line under the hero figure and three glyphs beside the
 * secondary figures. Plain SVG, no chart library: the block is on Home by default and must not pull one in. No axes and
 * no grid; the number next to each says what it shows, the glyphs only add its shape.
 */

const HEIGHT = 64;
const INSET = 4;

/**
 * A line with a faint area under it. Hover, touch or focus it to read a point (the arrow keys, Home and End move along
 * it); `summary` is what a screen reader hears for the whole chart, `describe` what it hears for one point.
 */
export function TrendLine({
  values,
  summary,
  tip,
  describe,
  className,
}: {
  values: number[];
  summary: string;
  tip: (index: number) => ReactNode;
  describe: (index: number) => string;
  className?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");
  const n = values.length;
  if (n === 0) return null;

  const lo = Math.min(...values);
  const span = Math.max(...values) - lo;
  const plot = HEIGHT - INSET * 2;
  // A flat line sits in the middle rather than on the floor, so "nothing changed" does not read as "nothing".
  const yOf = (v: number) => (span === 0 ? HEIGHT / 2 : INSET + (1 - (v - lo) / span) * plot);
  const xOf = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  const line = values.map((v, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(2)} ${yOf(v).toFixed(2)}`).join(" ");
  const area = `${line} L 100 ${HEIGHT} L 0 ${HEIGHT} Z`;

  const shown = active ?? n - 1;
  const left = xOf(shown);
  const top = (yOf(values[shown] ?? 0) / HEIGHT) * 100;

  const pick = (clientX: number, rect: DOMRect) => {
    if (rect.width === 0) return;
    setActive(Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * (n - 1)));
  };
  const move = (next: number) => {
    const i = Math.min(n - 1, Math.max(0, next));
    setActive(i);
    setSpoken(describe(i));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = active ?? n - 1;
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (step !== undefined) move(at + step);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(n - 1);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="img"
      aria-label={summary}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is read point by point with the arrow keys.
      tabIndex={0}
      className={cn("group/trend relative w-full touch-pan-y rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50", className)}
      style={{ height: HEIGHT }}
      onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
      onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => setActive(null)}
      onPointerUp={(e) => e.pointerType !== "mouse" && setActive(null)}
      onFocus={() => setActive((a) => a ?? n - 1)}
      onBlur={() => setActive(null)}
      onKeyDown={onKeyDown}
    >
      <svg width="100%" height={HEIGHT} viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" className="block overflow-visible">
        <path d={area} className="fill-chart-1/8" />
        <path
          d={line}
          fill="none"
          className="stroke-chart-1"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {active !== null && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-chart-1/30" style={{ left: `${left}%` }} />
      )}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1 ring-2 ring-card motion-safe:transition-[left,top] motion-safe:duration-150"
        style={{ left: `${left}%`, top: `${top}%` }}
      />
      {active !== null && (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1/2 z-10 w-max -translate-y-1/2 rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md",
            // Beside the guide, inside the chart: it never covers the figures around it.
            left > 55 ? "-translate-x-[calc(100%+0.75rem)]" : "translate-x-3",
          )}
          style={{ left: `${left}%` }}
        >
          {tip(active)}
        </div>
      )}
      <span aria-live="polite" className="sr-only">
        {spoken}
      </span>
    </div>
  );
}

/** One thin bar per day; a day without a value is a dot on the floor. Shape only: the figure beside it is the number. */
export function MicroBars({ values, className }: { values: (number | null)[]; className?: string }) {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  const h = 16;
  const pitch = 2;
  return (
    <svg
      aria-hidden="true"
      width={values.length * pitch}
      height={h}
      viewBox={`0 0 ${values.length * pitch} ${h}`}
      className={cn("shrink-0 overflow-visible", className)}
    >
      {values.map((v, i) => {
        const bar = v === null || max === 0 ? 1 : Math.max(2, (v / max) * h);
        return (
          <rect key={i} x={i * pitch} y={h - bar} width={1.25} height={bar} rx={0.5} className={v === null ? "fill-foreground/15" : "fill-foreground/35"} />
        );
      })}
    </svg>
  );
}

/** A thin ring for a share of 0–1. */
export function ShareRing({ share, className }: { share: number; className?: string }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const filled = Math.max(0, Math.min(1, share)) * c;
  return (
    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 18 18" className={cn("shrink-0 -rotate-90", className)}>
      <circle cx={9} cy={9} r={r} fill="none" strokeWidth={2} className="stroke-muted" />
      <circle cx={9} cy={9} r={r} fill="none" strokeWidth={2} strokeDasharray={`${filled} ${c}`} className="stroke-success" />
    </svg>
  );
}

const DOT_LIMIT = 12;

/** One dot per strategy, the running ones filled; left out when there are too many to count at a glance. */
export function CountDots({ on, total, className }: { on: number; total: number; className?: string }) {
  if (total <= 0 || total > DOT_LIMIT) return null;
  return (
    <span aria-hidden="true" className={cn("flex shrink-0 gap-1", className)}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={cn("size-1.5 rounded-full", i < on ? "bg-foreground/70" : "ring-1 ring-foreground/30 ring-inset")} />
      ))}
    </span>
  );
}
