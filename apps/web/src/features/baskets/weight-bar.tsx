import { CircleDollarSignIcon } from "lucide-react";
import { CASH, type ChainKey } from "@diversify/shared";
import { AssetSymbol } from "@/components/common/token-amount";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Same hue family as the primary accent, stepping lighter so neighbours stay distinguishable. */
export const segmentColor = (index: number, count: number) =>
  `color-mix(in oklab, var(--primary) ${Math.round(100 - (index / Math.max(1, count - 1)) * 62)}%, var(--card))`;

/** Soft, distinct allocations use the same colours as the editor's row markers in either theme. */
const ALLOCATION_HUES = [285, 165, 235, 65, 330, 195, 25, 120, 305, 85] as const;
export const allocationColor = (index: number) =>
  `color-mix(in oklab, oklch(76% 0.14 ${ALLOCATION_HUES[index % ALLOCATION_HUES.length]}) ${index < ALLOCATION_HUES.length ? 44 : 65}%, var(--card))`;

export interface WeightItem {
  token: string | null;
  bps: number;
  /** The token's chain when it is not the basket's own (chain lanes). */
  chain?: ChainKey;
}

interface WeightBarProps {
  chain: ChainKey;
  items: WeightItem[];
  size?: "sm" | "md";
  /** Show only the first N legend entries. */
  legendLimit?: number;
  /** False where each item already has its own row (the basket editor): the rows are the legend. */
  legend?: boolean;
  /** Larger labelled segments in the editor; blank rows still have their own colour. */
  showValues?: boolean;
  /** The item to highlight (the row being edited or pointed at); the other segments step back. */
  activeIndex?: number | null;
  /** Names the segments carry on hover, in item order. */
  labels?: readonly string[];
  /** Pointing at or clicking a segment: the editor highlights and focuses its row. */
  onSegmentHover?: (index: number | null) => void;
  onSegmentClick?: (index: number) => void;
  className?: string;
}

/** Stacked bar of a basket's weights with a legend that names every token. */
export function WeightBar({
  chain,
  items,
  size = "md",
  legendLimit,
  legend = true,
  showValues = false,
  activeIndex = null,
  labels,
  onSegmentHover,
  onSegmentClick,
  className,
}: WeightBarProps) {
  const t = useT();
  const shown = legendLimit ? items.slice(0, legendLimit) : items;
  const hidden = items.length - shown.length;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div
        className={cn("flex w-full gap-px overflow-hidden rounded-md bg-card", showValues ? "h-7" : size === "sm" ? "h-2" : "h-3")}
        role="img"
        aria-label={t("baskets.bar.weights", { list: items.map((i) => formatPct(i.bps / 100, { digits: 1 })).join(", ") })}
      >
        {items.map((item, i) => (
          // Pointer-only shortcuts to the rows: keyboard and screen-reader users reach the same rows directly.
          // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the row it leads to is focusable on its own
          // biome-ignore lint/a11y/useKeyWithClickEvents: as above
          <span
            key={`${item.token ?? "empty"}-${i}`}
            title={labels?.[i] ? `${labels[i]} ${formatPct(item.bps / 100, { digits: 1 })}` : undefined}
            onMouseEnter={onSegmentHover && (() => onSegmentHover(i))}
            onMouseLeave={onSegmentHover && (() => onSegmentHover(null))}
            onClick={onSegmentClick && (() => onSegmentClick(i))}
            className={cn(
              "transition-opacity motion-reduce:transition-none",
              showValues && "flex min-w-0 items-center justify-center overflow-hidden whitespace-nowrap text-xs font-medium text-foreground tabular-nums",
              onSegmentClick && "cursor-pointer",
              activeIndex !== null && activeIndex !== i && "opacity-35",
            )}
            style={{ width: `${item.bps / 100}%`, background: showValues ? allocationColor(i) : item.token ? segmentColor(i, items.length) : "var(--muted)" }}
          >
            {showValues && item.bps >= 1200 && formatPct(item.bps / 100, { digits: item.bps % 100 === 0 ? 0 : 1 })}
          </span>
        ))}
      </div>
      {legend && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {shown.map((item, i) => (
            <li key={`${item.token ?? "empty"}-${i}`} className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: item.token ? segmentColor(i, items.length) : "var(--muted)" }} />
              {item.token === CASH ? (
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CircleDollarSignIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  {t("baskets.bar.stablecoins")}
                </span>
              ) : item.token ? (
                <AssetSymbol chain={item.chain ?? chain} asset={item.token} />
              ) : (
                <span className="text-muted-foreground">{t("baskets.bar.notChosen")}</span>
              )}
              <span className="text-muted-foreground tabular-nums">{formatPct(item.bps / 100, { digits: 1 })}</span>
            </li>
          ))}
          {hidden > 0 && <li className="text-muted-foreground">{t("baskets.bar.more", { count: hidden })}</li>}
        </ul>
      )}
    </div>
  );
}
