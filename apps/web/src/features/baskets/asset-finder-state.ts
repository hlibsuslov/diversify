import { useMemo, useState } from "react";
import { type AssetCatalogRow, type AssetCatalogSort, type AssetKind, type AssetTheme, type ChainKey, DEFAULT_BUY_USD } from "@diversify/shared";
import { useBuySize } from "@/hooks/buy-context";
import { useDebounced } from "@/hooks/use-debounced";
import { type AssetListQuery, useAssetList } from "@/hooks/use-tokens";
import { normalizeDecimal } from "@/lib/format";
import { useLocale } from "@/lib/i18n";
import { underlyingsNamed } from "./asset-catalog-model";

export interface FinderFilters {
  chains: ChainKey[];
  issuers: string[];
  buyable: boolean;
  maxCostPct: number | null;
}
export const NO_FILTERS: FinderFilters = { chains: [], issuers: [], buyable: false, maxCostPct: null };

export interface FinderSort {
  by: AssetCatalogSort;
  desc: boolean;
}

/** What the window shows. It outlives the window: closed and opened again, it is where the owner left it, at the list. */
interface View {
  /** Null: every kind. */
  kind: AssetKind | null;
  theme: AssetTheme | null;
  search: string;
  filters: FinderFilters;
  sort: FinderSort | null;
  /** The asset opened over the list. */
  asset: AssetCatalogRow | null;
}
const START: View = { kind: null, theme: null, search: "", filters: NO_FILTERS, sort: null, asset: null };

/** The largest buy the server prices. */
const MAX_BUY_USD = 1_000_000;

const amountOf = (text: string): number | null => {
  const n = Number(normalizeDecimal(text));
  return text.trim() !== "" && Number.isFinite(n) && n > 0 && n <= MAX_BUY_USD ? n : null;
};

export const filterCount = (f: FinderFilters): number => [f.chains.length > 0, f.issuers.length > 0, f.buyable, f.maxCostPct !== null].filter(Boolean).length;

export function useFinder(open: boolean) {
  const { locale } = useLocale();
  const [view, setView] = useState<View>(START);
  // Untouched, the amount follows the basket's typical buy; while what is typed is no amount, the last good one stands.
  const usual = useBuySize().buyUsd;
  const [typed, setTyped] = useState<{ text: string; good: number | null } | null>(null);
  const amount = typed?.good ?? usual ?? DEFAULT_BUY_USD;
  const buyUsd = useDebounced(amount);
  const typedSearch = useDebounced(view.search.trim());
  const search = view.search.trim() === "" ? "" : typedSearch;

  const { kind, theme, filters, sort } = view;
  const asked = useMemo((): Omit<AssetListQuery, "buyUsd"> => {
    const underlyings = underlyingsNamed(search, locale);
    return {
      ...(kind && { kind }),
      ...(theme && { theme }),
      ...(search && { q: search }),
      ...(underlyings.length > 0 && { underlyings }),
      ...(filters.chains.length > 0 && { chains: filters.chains }),
      ...(filters.issuers.length > 0 && { issuers: filters.issuers }),
      ...(filters.buyable && { buyable: true }),
      ...(filters.maxCostPct !== null && { maxCostPct: filters.maxCostPct }),
      ...(sort && { sort: sort.by, desc: sort.desc }),
    };
  }, [kind, theme, search, locale, filters, sort]);
  const list = useAssetList({ ...asked, buyUsd }, { enabled: open });

  return {
    view,
    list,
    buyUsd,
    amountText: typed?.text ?? String(usual),
    amountWrong: typed !== null && amountOf(typed.text) === null,
    /** The question without the amount: another one starts at the top of its list. */
    question: JSON.stringify(asked),
    change: (next: Partial<View>) => setView((v) => ({ ...v, ...next })),
    // A category, a word or a filter is about the list, so it brings the list back.
    browse: (next: Partial<Omit<View, "asset">>) => setView((v) => ({ ...v, ...next, asset: null })),
    setAmount: (text: string) => setTyped((old) => ({ text, good: amountOf(text) ?? old?.good ?? usual })),
  };
}
export type Finder = ReturnType<typeof useFinder>;
