import { CircleDollarSignIcon } from "lucide-react";
import { CASH, type ChainKey } from "@diversify/shared";
import { AssetSymbol } from "@/components/common/token-amount";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { groupByChain } from "./by-chain";
import type { WeightRow } from "./weight-math";

/** Same hue family as the primary accent, stepping lighter so neighbours stay distinguishable. */
export const segmentColor = (index: number, count: number) =>
  `color-mix(in oklab, var(--primary) ${Math.round(100 - (index / Math.max(1, count - 1)) * 62)}%, var(--card))`;

/** Soft, distinct allocations in either theme. */
const ALLOCATION_HUES = [285, 165, 235, 65, 330, 195, 25, 120, 305, 85] as const;
export const allocationColor = (index: number) =>
  `color-mix(in oklab, oklch(76% 0.14 ${ALLOCATION_HUES[index % ALLOCATION_HUES.length]}) ${index < ALLOCATION_HUES.length ? 44 : 65}%, var(--card))`;

/** A chain's tint by its place in the basket's list of chains; `strong` is the second tone neighbours of one chain alternate with. */
export const chainTint = (place: number, strong = false) =>
  `color-mix(in oklab, oklch(76% 0.14 ${ALLOCATION_HUES[place % ALLOCATION_HUES.length]}) ${strong ? 62 : 44}%, var(--card))`;
/** The stablecoin share in the same bar: no chain's, so no hue. */
export const CASH_TINT = "color-mix(in oklab, var(--muted-foreground) 25%, var(--card))";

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
  className?: string;
}

/** Stacked bar of a basket's weights with a legend that names every token. */
export function WeightBar({ chain, items, size = "md", legendLimit, className }: WeightBarProps) {
  const t = useT();
  const shown = legendLimit ? items.slice(0, legendLimit) : items;
  const hidden = items.length - shown.length;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div
        className={cn("flex w-full gap-px overflow-hidden rounded-md bg-card", size === "sm" ? "h-2" : "h-3")}
        role="img"
        aria-label={t("baskets.bar.weights", { list: items.map((i) => formatPct(i.bps / 100, { digits: 1 })).join(", ") })}
      >
        {items.map((item, i) => (
          <span
            key={`${item.token ?? "empty"}-${i}`}
            style={{ width: `${item.bps / 100}%`, background: item.token ? segmentColor(i, items.length) : "var(--muted)" }}
          />
        ))}
      </div>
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
    </div>
  );
}

interface ChainBarProps {
  /** The basket's own chain: the first group. */
  chain: ChainKey;
  /** The editor's rows in the order shown; a segment's `pos` is its row's place here. */
  entries: readonly { row: WeightRow; i: number }[];
  /** What the bar says to a screen reader: the chains and their shares (the rows themselves are the per-token list). */
  label: string;
  /** What a segment is called on hover. */
  nameOf: (row: WeightRow, i: number) => string;
  /** The row pointed at or being edited; the other segments step back. */
  active: number | null;
  onHover: (pos: number | null) => void;
  onPick: (pos: number) => void;
  className?: string;
}

/**
 * The basket editor's bar: one segment per row, grouped and tinted by the chain the row is bought on (two tones of a chain alternate,
 * so neighbours part), the stablecoin share grey and last. No numbers inside: the list of chains under it has them.
 */
export function ChainBar({ chain, entries, label, nameOf, active, onHover, onPick, className }: ChainBarProps) {
  // `groupByChain` numbers the rows it is given, so a row's `i` there is its place in `entries`.
  const { groups } = groupByChain(
    entries.map((e) => e.row),
    chain,
  );
  const segments = [
    ...groups.flatMap((g, place) => g.rows.map(({ i: pos }, k) => ({ pos, background: chainTint(place, k % 2 === 1) }))),
    ...entries.flatMap(({ row }, pos) => (row.token === CASH ? [{ pos, background: CASH_TINT }] : [])),
  ].map((segment) => ({ ...segment, ...entries[segment.pos]! }));
  return (
    <div className={cn("flex h-3 w-full gap-px overflow-hidden rounded bg-popover", className)} role="img" aria-label={label}>
      {segments.map(({ row, i, pos, background }) => (
        // Pointer-only shortcuts to the rows: keyboard and screen-reader users reach the same rows directly.
        // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the row it leads to is focusable on its own
        // biome-ignore lint/a11y/useKeyWithClickEvents: as above
        <span
          key={i}
          title={`${nameOf(row, i)} ${formatPct(row.bps / 100, { digits: 2 })}`}
          onMouseEnter={() => onHover(pos)}
          onMouseLeave={() => onHover(null)}
          onClick={() => onPick(pos)}
          className={cn("min-w-px cursor-pointer transition-opacity motion-reduce:transition-none", active !== null && active !== pos && "opacity-35")}
          style={{ width: `${row.bps / 100}%`, background }}
        />
      ))}
    </div>
  );
}
