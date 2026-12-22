import { CHAINS, isStaleFigure, type ChainKey, type MarketFigure } from "@diversify/shared";
import { dash, formatAge, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Where a figure came from and when, in one line: "CoinGecko · same asset on all chains · 5m ago". */
export function useFigureNote() {
  const t = useT();
  return (f: MarketFigure, chain: ChainKey): string => {
    if (f.value === null || f.source === null) return t(`market.${f.state === "value" ? "none" : f.state}`);
    const parts: string[] = [t(`market.source.${f.source}`)];
    if (f.venue === "dex") parts.push(t("market.dexOn", { chain: CHAINS[chain].name }));
    else if (f.venue === "all") parts.push(t("market.allVenues"));
    if (f.source === "xstocks") parts.push(t("market.sharePrice"));
    else if (f.scope === "asset" && f.source !== "sec-edgar") parts.push(t("market.sameAsset"));
    if (f.asOf) parts.push(timeAgo(f.asOf));
    return parts.join(" · ");
  };
}

/**
 * A market figure as text, never a bare blank: the value, its age after it when older than MARKET_STALE_MS, and the source in the
 * tooltip; a missing value is a dash whose tooltip says why (not fetched yet, no source, ETF, test network).
 */
export function MarketValue({
  figure,
  chain,
  format,
  className,
  age = "text",
  missing = "dash",
}: {
  figure: MarketFigure;
  chain: ChainKey;
  format: (value: number) => string;
  className?: string;
  /** How a stale value shows it: its age after it ("text"), or muted with the age in the tooltip (dense rows: one age per row). */
  age?: "text" | "muted";
  /** "text": a value no source has says so in words (the one figure a row leads with); "dash": a dash, the reason in the tooltip. */
  missing?: "dash" | "text";
}) {
  const t = useT();
  const note = useFigureNote()(figure, chain);
  if (figure.value === null) {
    return (
      <span className={cn("text-muted-foreground", className)} title={note} data-figure={figure.state}>
        <span aria-hidden="true">{missing === "text" && figure.state === "none" ? t("market.noSource") : dash}</span>
        <span className="sr-only">{note}</span>
      </span>
    );
  }
  const stale = isStaleFigure(figure);
  return (
    <span className={cn(className, stale && age === "muted" && "text-muted-foreground")} title={note} data-figure={stale ? "stale" : "value"}>
      {format(figure.value)}
      {stale && age === "text" && figure.asOf && <span className="ml-1 text-xs font-normal text-muted-foreground">· {formatAge(figure.asOf)}</span>}
    </span>
  );
}
