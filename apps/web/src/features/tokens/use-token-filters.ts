import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { ChainKey, defaultTokenSort, StockProvider, TOKEN_SORT_DEFAULT_DIR, TradingStatus, type TokenQuery, type TokenSort } from "@diversify/shared";
import { DEFAULT_PAGE_SIZE, pageSizeOf, rememberPageSize, rememberedPageSize, withPage } from "./page-size";

export type SortKey = TokenSort;
export type SortDir = NonNullable<TokenQuery["dir"]>;
export type MaxRisk = NonNullable<TokenQuery["maxRisk"]>;
export type AssetClassFilter = "all" | NonNullable<TokenQuery["assetClass"]>;

/** Every sort the server offers. Each starts in its natural direction (rank #1 first, A to Z, the rest biggest or newest first) and a second click flips it. */
export const SORTS: SortKey[] = ["liquidity", "volume", "marketCap", "change24h", "price", "rank", "symbol", "chain", "pairAge", "updated"];
export const defaultDir = (sort: SortKey): SortDir => TOKEN_SORT_DEFAULT_DIR[sort];
const RISKS: MaxRisk[] = ["low", "medium", "high"];

export interface TokenFilters {
  chain: ChainKey | undefined;
  assetClass: AssetClassFilter;
  q: string;
  verified: boolean;
  favorite: boolean;
  minLiquidityUsd: number | undefined;
  minVolume24hUsd: number | undefined;
  maxRisk: MaxRisk | undefined;
  tag: string | undefined;
  /** Tokenized stocks of one issuer. */
  issuer: StockProvider | undefined;
  /** The next three read each token's last availability check; a token never checked matches none of them. */
  availableToBuy: boolean;
  availableToSell: boolean;
  /** USD amount the last check must have covered. */
  amountUsd: number | undefined;
  tradingStatus: TradingStatus | undefined;
  /** Only the trusted universe: top {TRUSTED_RANK_MAX} by market cap, plus stocks from trusted issuers. */
  trusted: boolean;
  sort: SortKey;
  /** Direction of the sort as shown: the URL value, or the sort's natural one. */
  dir: SortDir;
  /** 0-based. */
  page: number;
  pageSize: number;
}

/**
 * A change to the filters. A toggle is a function of what is set now: the address bar can already hold a change the
 * screen hasn't drawn yet (an undo, a click just before), and flipping the drawn value would undo that change.
 */
export type FilterChange = Partial<TokenFilters> | ((current: TokenFilters) => Partial<TokenFilters>);

/** The sort the URL names, or the default: market-cap rank while searching, liquidity otherwise. */
function readSort(v: string | null, q: string | null): SortKey {
  return SORTS.includes(v as SortKey) ? (v as SortKey) : defaultTokenSort(q ?? "");
}
function readDir(v: string | null): SortDir | undefined {
  return v === "asc" || v === "desc" ? v : undefined;
}

/**
 * The address bar as it is now. React Router gives a functional update the params of the last render, so
 * two changes made before it re-renders (two quick clicks, a key press right after a click) would
 * overwrite each other; the history entry is already current by then.
 */
const currentParams = () => new URLSearchParams(window.location.search);

function num(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** The filters a query string holds; anything unknown or malformed reads as off. */
export function readFilters(params: URLSearchParams, remembered = DEFAULT_PAGE_SIZE): TokenFilters {
  const chain = ChainKey.safeParse(params.get("chain"));
  const sort = readSort(params.get("sort"), params.get("q"));
  const risk = params.get("risk") as MaxRisk | null;
  const cls = params.get("class");
  const issuer = StockProvider.safeParse(params.get("issuer"));
  const status = TradingStatus.safeParse(params.get("status"));
  return {
    chain: chain.success ? chain.data : undefined,
    assetClass: cls === "crypto" || cls === "stock" ? cls : "all",
    q: params.get("q") ?? "",
    verified: params.get("verified") === "1",
    favorite: params.get("favorite") === "1",
    minLiquidityUsd: num(params.get("minLiq")),
    minVolume24hUsd: num(params.get("minVol")),
    maxRisk: risk && RISKS.includes(risk) ? risk : undefined,
    tag: params.get("tag") ?? undefined,
    issuer: issuer.success ? issuer.data : undefined,
    availableToBuy: params.get("buy") === "1",
    availableToSell: params.get("sell") === "1",
    amountUsd: num(params.get("amount")),
    tradingStatus: status.success ? status.data : undefined,
    trusted: params.get("top") === "1",
    sort,
    dir: readDir(params.get("dir")) ?? defaultDir(sort),
    page: Math.max(0, Math.trunc(Number(params.get("page") ?? 0)) || 0),
    pageSize: pageSizeOf(params, remembered),
  };
}

/** Page and page size: in the URL like the filters, with the size chosen last kept for the next visit. */
function usePaging(setParams: ReturnType<typeof useSearchParams>[1]) {
  const [remembered, setRemembered] = useState(rememberedPageSize);

  /**
   * Turns to a page. Turning is a step in the history, so Back returns to the page before; a correction (a page past the
   * end) replaces the address instead.
   */
  const setPage = useCallback(
    (page: number, { replace = false }: { replace?: boolean } = {}) => {
      const prev = currentParams();
      setParams(withPage(prev, page, pageSizeOf(prev, remembered), remembered), { replace });
    },
    [setParams, remembered],
  );

  /** Another page size, on the page that holds `keepRow` (0-based across all results). Remembered for the next visit. */
  const setPageSize = useCallback(
    (size: number, keepRow: number) => {
      rememberPageSize(size);
      setRemembered(size);
      setParams(withPage(currentParams(), Math.floor(keepRow / size), size), { replace: true });
    },
    [setParams],
  );

  return { remembered, setPage, setPageSize };
}

/** Filter state lives in the URL, so views are shareable and the back button works. */
export function useTokenFilters() {
  const [params, setParams] = useSearchParams();

  const { remembered, setPage, setPageSize } = usePaging(setParams);
  const filters = useMemo(() => readFilters(params, remembered), [params, remembered]);

  const update = useCallback(
    (change: FilterChange) => {
      const prev = currentParams();
      const patch = typeof change === "function" ? change(readFilters(prev)) : change;
      const next = new URLSearchParams(prev);
      const set = (key: string, value: string | number | boolean | undefined) => {
        if (value === undefined || value === "" || value === false || value === 0) next.delete(key);
        else next.set(key, value === true ? "1" : String(value));
      };
      if ("chain" in patch) set("chain", patch.chain);
      if ("assetClass" in patch) set("class", patch.assetClass === "all" ? undefined : patch.assetClass);
      if ("q" in patch) set("q", patch.q);
      if ("verified" in patch) set("verified", patch.verified);
      if ("favorite" in patch) set("favorite", patch.favorite);
      if ("minLiquidityUsd" in patch) set("minLiq", patch.minLiquidityUsd);
      if ("minVolume24hUsd" in patch) set("minVol", patch.minVolume24hUsd);
      if ("maxRisk" in patch) set("risk", patch.maxRisk);
      if ("tag" in patch) set("tag", patch.tag);
      if ("issuer" in patch) set("issuer", patch.issuer);
      if ("availableToBuy" in patch) set("buy", patch.availableToBuy);
      if ("availableToSell" in patch) set("sell", patch.availableToSell);
      if ("amountUsd" in patch) set("amount", patch.amountUsd);
      if ("tradingStatus" in patch) set("status", patch.tradingStatus);
      if ("trusted" in patch) set("top", patch.trusted);
      if ("sort" in patch || "dir" in patch) {
        // A new sort starts in its own natural direction; only a direction that differs from it is kept in the URL.
        const sort = patch.sort ?? readSort(prev.get("sort"), prev.get("q"));
        const dir = "dir" in patch ? patch.dir : "sort" in patch ? undefined : readDir(prev.get("dir"));
        set("sort", sort === defaultTokenSort(next.get("q") ?? "") ? undefined : sort);
        set("dir", dir === defaultDir(sort) ? undefined : dir);
      }
      // Other conditions make another list: back to its first page.
      setParams(withPage(next, 0, pageSizeOf(prev, remembered), remembered), { replace: true });
    },
    [setParams, remembered],
  );

  /** A column header or the sort menu: another key starts that sort, the same key flips its direction. */
  const toggleSort = useCallback(
    (key: SortKey) => update(key === filters.sort ? { dir: filters.dir === "asc" ? "desc" : "asc" } : { sort: key }),
    [update, filters.sort, filters.dir],
  );

  /** Every filter and the search off; the sort is a separate choice and stays, and so does an open token. */
  const clear = useCallback(() => {
    const prev = currentParams();
    const next = new URLSearchParams();
    for (const key of ["sort", "dir", "token", "size"]) {
      const value = prev.get(key);
      if (value) next.set(key, value);
    }
    setParams(next, { replace: true });
  }, [setParams]);

  /** Puts back an earlier set of conditions (the query string it was read from), from its first page. */
  const restore = useCallback(
    (search: string) => {
      const next = new URLSearchParams(search);
      next.delete("page");
      setParams(next, { replace: true });
    },
    [setParams],
  );

  const query = useMemo<Partial<TokenQuery>>(
    () => ({
      ...(filters.chain && { chain: filters.chain }),
      ...(filters.assetClass !== "all" && { assetClass: filters.assetClass }),
      ...(filters.q && { q: filters.q }),
      ...(filters.verified && { verified: true }),
      // The catalog is where anything is inspected: a search here lists unverified tokens too, ranked last.
      ...(filters.q && !filters.verified && { unverified: true }),
      ...(filters.favorite && { favorite: true }),
      ...(filters.minLiquidityUsd && { minLiquidityUsd: filters.minLiquidityUsd }),
      ...(filters.minVolume24hUsd && { minVolume24hUsd: filters.minVolume24hUsd }),
      ...(filters.maxRisk && { maxRisk: filters.maxRisk }),
      ...(filters.tag && { tag: filters.tag }),
      ...(filters.issuer && { issuer: filters.issuer }),
      ...(filters.availableToBuy && { availableToBuy: true }),
      ...(filters.availableToSell && { availableToSell: true }),
      ...(filters.amountUsd && { availableForUsd: filters.amountUsd }),
      ...(filters.tradingStatus && { tradingStatus: filters.tradingStatus }),
      ...(filters.trusted && { trusted: true }),
      sort: filters.sort,
      ...(filters.dir !== defaultDir(filters.sort) && { dir: filters.dir }),
      limit: filters.pageSize,
      offset: filters.page * filters.pageSize,
    }),
    [filters],
  );

  /** Filters behind the "Filters" button; the search box is always in view, so it is not counted here. */
  const panelCount = [
    filters.chain,
    filters.assetClass !== "all" ? filters.assetClass : undefined,
    filters.verified || undefined,
    filters.favorite || undefined,
    filters.trusted || undefined,
    filters.minLiquidityUsd,
    filters.minVolume24hUsd,
    filters.maxRisk,
    filters.tag,
    filters.issuer,
    filters.availableToBuy || undefined,
    filters.availableToSell || undefined,
    filters.amountUsd,
    filters.tradingStatus,
  ].filter(Boolean).length;
  const activeCount = panelCount + (filters.q ? 1 : 0);

  return { filters, query, update, setPage, setPageSize, toggleSort, clear, restore, activeCount, panelCount, params, setParams };
}
