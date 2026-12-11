import { CircleDollarSignIcon } from "lucide-react";
import { CASH, type ChainKey } from "@diversify/shared";
import { AssetSymbol } from "@/components/common/token-amount";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Same hue family as the primary accent, stepping lighter so neighbours stay distinguishable. */
export const segmentColor = (index: number, count: number) =>
  `color-mix(in oklab, var(--primary) ${Math.round(100 - (index / Math.max(1, count - 1)) * 62)}%, var(--card))`;

export interface WeightItem {
  token: string | null;
  bps: number;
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
              <AssetSymbol chain={chain} asset={item.token} />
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
