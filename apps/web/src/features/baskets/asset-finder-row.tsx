import type { ReactNode } from "react";
import { CheckIcon, ChevronRightIcon, InfoIcon } from "lucide-react";
import type { AssetCatalogRow, PlacementWhy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { PREMIUM_SHOWN_PCT } from "@/components/common/chain-comparison-model";
import { sizeText, waitText } from "@/components/common/liquidity-chip-model";
import { TokenIcon } from "@/components/common/token-icon";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatFeeUsd, formatPct } from "@/lib/format";
import { type Locale, type Translate, useLocale, useT } from "@/lib/i18n";
import { issuerName } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { availability, catalogCost, catalogStatus, followsName, minBuyShown, rowOption } from "./asset-catalog-model";

/** The table's columns where it is wide enough for them; under that a row is two lines. The header and every row share them. */
export const COLUMNS = {
  withIssuer: "@3xl:grid-cols-[minmax(0,1fr)_7rem_7.5rem_9rem_9.5rem_1rem]",
  plain: "@3xl:grid-cols-[minmax(0,1fr)_7.5rem_9rem_9.5rem_1rem]",
};
export const ROW = "grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-3 px-3 @3xl:gap-x-4";

/** What it is, in the panel's language; a metal says whether the token is the metal or a fund's share. */
export function assetName(r: AssetCatalogRow, locale: Locale, t: Translate): string {
  const name = followsName(r, locale);
  if (r.kind !== "commodity") return name;
  if (r.instrument !== "token") return `${name} · ${t("baskets.finder.fund")}`;
  return r.unit.of === "troy_ounce" && r.unit.perToken === 1 ? `${name} · ${t("baskets.finder.ounce")}` : name;
}

/** What a buyer has to know about it besides its name. */
export function assetNotes(r: AssetCatalogRow, t: Translate): string[] {
  return [
    r.leverage < 0 ? t("baskets.finder.inverse") : null,
    r.holds === "futures" || r.holds === "miners" ? t(`baskets.finder.holds.${r.holds}`) : null,
    r.unit.of === "share" && (r.unit.perToken ?? 1) >= 2 ? t("baskets.finder.perToken", { count: r.unit.perToken ?? 1 }) : null,
    r.premiumPct !== null && Math.abs(r.premiumPct) >= PREMIUM_SHOWN_PCT
      ? t("compare.premium", { pct: formatPct(r.premiumPct, { sign: true, digits: 1 }) })
      : null,
  ].filter((x) => x !== null);
}

/** The reason there is nothing to buy, in the comparison's words. */
function whyText(why: PlacementWhy, t: Translate): string {
  const { code, usd, pct } = why;
  if (code === "not_measured" || code === "outdated") return t("baskets.finder.notMeasured");
  if (code === "market_closed") return t("baskets.finder.marketClosed");
  if (code === "no_sale_back" || ((code === "too_large" || code === "small_pools") && usd === null)) return t("compare.why.no_market");
  return t(`compare.why.${code}`, { usd: usd === null ? "—" : sizeText(usd), pct: formatPct(pct) });
}

/** The word in the cell, and the sentence behind it when the word isn't all. */
function availabilityText(r: AssetCatalogRow, buyUsd: number, t: Translate): { word: string; why: string | null } {
  const a = availability(r, buyUsd);
  const status = catalogStatus(r);
  const reason = status.kind === "blocked" ? whyText(status.why, t) : null;
  if (a.kind === "yes") return { word: t("baskets.finder.yes"), why: null };
  if (a.kind === "from") {
    const usd = sizeText(a.usd);
    return { word: t("baskets.finder.from", { usd }), why: minBuyShown(r, buyUsd) === null ? reason : t("baskets.finder.minBuy", { usd }) };
  }
  if (a.kind === "closed") return { word: t("baskets.finder.marketClosed"), why: catalogCost(r) ? t("compare.measuredClosed") : null };
  if (a.kind === "measuring") return { word: t("baskets.finder.measuring"), why: null };
  if (a.kind === "unmeasured")
    return { word: t("baskets.finder.notMeasured"), why: status.kind === "unmeasured" && status.wait ? waitText(status.wait, t) : null };
  return { word: t("baskets.finder.no"), why: reason };
}

/** A sentence on hover. The row's button is under it, and says the same to a screen reader. */
function Aside({ text, className, children }: { text: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("pointer-events-auto relative", className)}>{children}</span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

interface FinderRowProps {
  row: AssetCatalogRow;
  buyUsd: number;
  withIssuer: boolean;
  /** The figures belong to another amount: the new ones are on their way. */
  repricing: boolean;
  onPick: (row: AssetCatalogRow) => void;
}

export function FinderRow({ row, buyUsd, withIssuer, repricing, onPick }: FinderRowProps) {
  const t = useT();
  const { locale } = useLocale();
  const option = rowOption(row);
  const cost = catalogCost(row);
  const notes = assetNotes(row, t);
  const { word, why } = availabilityText(row, buyUsd, t);
  const issuer = option && issuerName(option.issuer);
  const network = option && chainShortName(option.chain);
  const fine = availability(row, buyUsd).kind === "yes";

  return (
    <div
      role="row"
      // Rows out of view are not laid out: a list of two thousand scrolls as one of twenty.
      className={cn(
        ROW,
        withIssuer ? COLUMNS.withIssuer : COLUMNS.plain,
        "relative min-h-14 border-b border-border/60 text-sm transition-colors [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto] hover:bg-muted/50 @3xl:min-h-12 @3xl:[contain-intrinsic-size:auto_3rem]",
      )}
    >
      <div role="cell" className="flex min-w-0 items-center gap-3">
        {option ? <TokenIcon chain={option.chain} asset={option.address} symbol={row.ticker} /> : <span className="size-6 shrink-0" />}
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              data-asset={row.id}
              onClick={() => onPick(row)}
              className="flex min-w-0 items-baseline gap-2 text-left outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
            >
              <span className="shrink-0 font-semibold">{row.ticker}</span>
              <span className="truncate text-muted-foreground @3xl:text-foreground">{assetName(row, locale, t)}</span>
              <span className="sr-only">{[...notes, why].filter(Boolean).join(". ")}</span>
            </button>
            {row.leverage !== 1 && <Badge variant="outline">{row.leverage}x</Badge>}
            {notes.length > 0 && (
              <Aside text={notes.join(" · ")} className="shrink-0">
                <InfoIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Aside>
            )}
          </div>
          {option && (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground @3xl:hidden">
              <ChainIcon chain={option.chain} size={14} />
              <span className="truncate">{[network, issuer].filter(Boolean).join(" · ")}</span>
            </div>
          )}
        </div>
      </div>
      {withIssuer && (
        <div role="cell" className="hidden truncate @3xl:block">
          {issuer ?? <span className="text-muted-foreground">—</span>}
        </div>
      )}
      <div role="cell" className="hidden min-w-0 items-center gap-2 @3xl:flex">
        {option && <ChainIcon chain={option.chain} size={16} />}
        <span className="truncate">{network ?? "—"}</span>
      </div>
      <div role="presentation" className="flex flex-col items-end gap-0.5 @3xl:contents">
        <div role="cell" className="flex items-baseline gap-2 tabular-nums">
          {repricing ? (
            <Skeleton className="h-4 w-24" />
          ) : cost ? (
            <>
              <span className="font-medium whitespace-nowrap @3xl:min-w-14 @3xl:text-right">{formatFeeUsd(cost.usd)}</span>
              <span className="text-xs whitespace-nowrap text-muted-foreground">{formatPct(cost.pct)}</span>
            </>
          ) : (
            <span className="text-muted-foreground @3xl:min-w-14 @3xl:text-right">—</span>
          )}
        </div>
        <div role="cell" className="flex min-w-0 text-xs @3xl:text-sm">
          {repricing ? (
            <Skeleton className="h-4 w-14" />
          ) : fine ? (
            <span className="flex items-center gap-1.5">
              <CheckIcon className="size-4 shrink-0 text-success" aria-hidden="true" />
              {word}
            </span>
          ) : why ? (
            <Aside text={why} className="truncate text-muted-foreground underline decoration-dotted underline-offset-4">
              {word}
            </Aside>
          ) : (
            <span className="truncate text-muted-foreground">{word}</span>
          )}
        </div>
      </div>
      <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
    </div>
  );
}

/** A row's place while the list is read. */
export function SkeletonRow({ withIssuer }: { withIssuer: boolean }) {
  return (
    <div aria-hidden="true" className={cn(ROW, withIssuer ? COLUMNS.withIssuer : COLUMNS.plain, "min-h-14 border-b border-border/60 @3xl:min-h-12")}>
      <span className="flex items-center gap-3">
        <Skeleton className="size-6 shrink-0 rounded-full" />
        <Skeleton className="h-4 w-40 max-w-full" />
      </span>
      {withIssuer && <Skeleton className="hidden h-4 w-14 @3xl:block" />}
      <Skeleton className="hidden h-4 w-20 @3xl:block" />
      <Skeleton className="h-4 w-20" />
      <Skeleton className="hidden h-4 w-12 @3xl:block" />
    </div>
  );
}
