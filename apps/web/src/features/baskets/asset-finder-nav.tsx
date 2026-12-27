import type { ComponentType } from "react";
import { BitcoinIcon, ChartNoAxesColumnIcon, ChartPieIcon, GemIcon, LayersIcon } from "lucide-react";
import { AssetKind, type AssetTheme } from "@diversify/shared";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const ICONS: Record<AssetKind | "all", ComponentType<{ className?: string }>> = {
  all: LayersIcon,
  crypto: BitcoinIcon,
  stock: ChartNoAxesColumnIcon,
  etf: ChartPieIcon,
  commodity: GemIcon,
};

const ITEM =
  "flex w-full items-center rounded-lg px-2.5 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 aria-[current=true]:font-medium aria-[current=true]:text-primary dark:aria-[current=true]:text-foreground";

interface FinderNavProps {
  kind: AssetKind | null;
  theme: AssetTheme | null;
  /** The themes the chosen kind has assets of. */
  themes: readonly AssetTheme[];
  onPick: (kind: AssetKind | null, theme: AssetTheme | null) => void;
  className?: string;
}

/** What to look through: the kinds, and under them the themes of the chosen one. */
export function FinderNav({ kind, theme, themes, onPick, className }: FinderNavProps) {
  const t = useT();
  return (
    <nav aria-label={t("baskets.finder.kind")} className={cn("flex flex-col gap-0.5", className)}>
      {(["all", ...AssetKind.options] as const).map((k) => {
        const Icon = ICONS[k];
        const own = k === "all" ? null : k;
        return (
          <button
            key={k}
            type="button"
            aria-current={own === kind}
            onClick={() => onPick(own, null)}
            className={cn(ITEM, "h-9 shrink-0 gap-2.5 pointer-coarse:h-11 aria-[current=true]:bg-primary/10 dark:aria-[current=true]:bg-primary/20")}
          >
            <Icon className={cn("size-[18px] shrink-0", own === kind ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
            <span className="min-w-0 truncate">{t(`baskets.finder.kinds.${k}`)}</span>
          </button>
        );
      })}
      {(kind === "etf" || kind === "commodity") && themes.length > 1 && (
        <div className="mt-2.5 flex flex-col gap-0.5 border-t border-border/70 pt-3">
          <p className="px-2.5 pb-1 text-xs text-muted-foreground">{t("baskets.finder.categories")}</p>
          {[null, ...themes].map((x) => (
            <button
              key={x ?? "all"}
              type="button"
              aria-current={x === theme}
              onClick={() => onPick(kind, x)}
              className={cn(ITEM, "h-8 shrink-0 pointer-coarse:h-11", x !== theme && "text-muted-foreground hover:text-foreground")}
            >
              <span className="min-w-0 truncate">{t(x ? `baskets.finder.themes.${x}` : `baskets.finder.allOf.${kind}`)}</span>
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}
