import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The small charts of Home's "Status and numbers": a trend line under the hero figure and three glyphs beside the
 * secondary figures. Plain SVG, no chart library: the block is on Home by default and must not pull one in. No axes and
 * no grid; the number next to each says what it shows, the glyphs only add its shape.
 */

const HEIGHT = 64;
const INSET = 4;

function plotX(index: number, count: number) {
  return count === 1 ? 50 : (index / (count - 1)) * 100;
}

/** Keep the marker on the line between days, while the tooltip rounds to an actual sample. */
function paintGuide(chart: HTMLElement, points: number[], fraction: number) {
  const position = fraction * (points.length - 1);
  const before = Math.floor(position);
  const from = points[before] ?? HEIGHT / 2;
  const to = points[before + 1] ?? from;
  const y = from + (to - from) * (position - before);
  chart.style.setProperty("--trend-x", `${plotX(position, points.length)}%`);
  chart.style.setProperty("--trend-y", `${(y / HEIGHT) * 100}%`);
}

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
  const chart = useRef<HTMLDivElement>(null);
  const position = useRef<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");
  const { points, line } = useMemo(() => {
    const lo = Math.min(...values);
    const span = Math.max(...values) - lo;
    const plot = HEIGHT - INSET * 2;
    // A flat line sits in the middle of the chart.
    const points = values.map((v) => (span === 0 ? HEIGHT / 2 : INSET + (1 - (v - lo) / span) * plot));
    const line = points.map((y, i) => `${i === 0 ? "M" : "L"} ${plotX(i, points.length)} ${y}`).join(" ");
    return { points, line };
  }, [values]);
  useLayoutEffect(() => {
    if (chart.current && position.current !== null && points.length > 0) paintGuide(chart.current, points, position.current);
  }, [points]);

  const n = values.length;
  if (n === 0) return null;

  const area = `${line} L 100 ${HEIGHT} L 0 ${HEIGHT} Z`;
  const show = (element: HTMLDivElement, fraction: number) => {
    position.current = fraction;
    paintGuide(element, points, fraction);
    setActive(Math.round(fraction * (n - 1)));
  };
  const pick = (element: HTMLDivElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0) return;
    show(element, Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)));
  };
  const dismiss = () => {
    position.current = null;
    chart.current?.style.removeProperty("--trend-x");
    chart.current?.style.removeProperty("--trend-y");
    setActive(null);
    setSpoken("");
  };
  const move = (element: HTMLDivElement, next: number) => {
    const i = Math.min(n - 1, Math.max(0, next));
    show(element, n === 1 ? 0.5 : i / (n - 1));
    setSpoken(describe(i));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    delete e.currentTarget.dataset.pointerFocus;
    const at = active ?? n - 1;
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (step !== undefined) move(e.currentTarget, at + step);
    else if (e.key === "Home") move(e.currentTarget, 0);
    else if (e.key === "End") move(e.currentTarget, n - 1);
    else if (e.key === "Escape" && active !== null) dismiss();
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={chart}
      role="img"
      aria-label={summary}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is read point by point with the arrow keys.
      tabIndex={0}
      className={cn(
        "relative w-full touch-pan-y cursor-crosshair rounded-md outline-none focus-visible:not-data-[pointer-focus]:ring-3 focus-visible:ring-ring/50",
        className,
      )}
      style={{ height: HEIGHT }}
      onPointerDown={(e) => {
        e.currentTarget.dataset.pointerFocus = "";
        if (e.pointerType === "touch") e.currentTarget.focus({ preventScroll: true });
        pick(e.currentTarget, e.clientX);
      }}
      onPointerMove={(e) => pick(e.currentTarget, e.clientX)}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") dismiss();
      }}
      onPointerCancel={dismiss}
      onFocus={(e) => {
        if (position.current === null) show(e.currentTarget, 1);
      }}
      onBlur={(e) => {
        delete e.currentTarget.dataset.pointerFocus;
        dismiss();
      }}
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
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-(--trend-x) border-l border-chart-1/50 border-dashed" />
      )}
      <span
        data-slot="trend-marker"
        aria-hidden="true"
        className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1 ring-2 ring-card"
        style={{
          left: `var(--trend-x, ${plotX(n - 1, n)}%)`,
          top: `var(--trend-y, ${((points[n - 1] ?? HEIGHT / 2) / HEIGHT) * 100}%)`,
        }}
      />
      {active !== null && (
        <div
          data-slot="trend-tooltip"
          aria-hidden="true"
          className="pointer-events-none absolute top-full z-10 mt-2 w-44 max-w-full -translate-x-1/2 rounded-xl bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-lg ring-1 ring-foreground/10 @3xl:top-auto @3xl:bottom-full @3xl:mt-0 @3xl:mb-2"
          style={{ left: "clamp(min(5.5rem, 50%), var(--trend-x), max(50%, calc(100% - 5.5rem)))" }}
        >
          {tip(Math.min(active, n - 1))}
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
