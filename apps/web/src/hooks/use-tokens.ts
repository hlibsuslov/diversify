import { useBuySize } from "./buy-context";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import {
  CHAINS,
  NATIVE,
  type AssetRepresentationGroup,
  type ChainKey,
  type Placement,
  type PlacementRequest,
  type Token,
  type TokenQuery,
  type AssetCatalog,
  type AssetCatalogQuery,
} from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { TokenPage } from "@/lib/types";

type TokenListQuery = Partial<TokenQuery>;

/** Paged lists live under their own prefix so their cached shape (InfiniteData) never mixes with plain pages. */
export const PAGED_KEY = ["tokens", "pages"] as const;
export const LIST_KEY = ["tokens", "list"] as const;

/** Seed the per-token cache from list results so amount rows rarely need their own request. */
function seedTokens(qc: QueryClient, items: Token[]) {
  for (const t of items) qc.setQueryData(qk.token(t.chain, t.address), t);
}

function invalidateTokenLists(qc: QueryClient) {
  return Promise.all([qc.invalidateQueries({ queryKey: LIST_KEY }), qc.invalidateQueries({ queryKey: PAGED_KEY })]);
}

export function useTokens(query: TokenListQuery, opts: { enabled?: boolean } = {}) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.tokens(query),
    queryFn: async ({ signal }) => {
      const page = await api.get<TokenPage>("/tokens", query, signal);
      seedTokens(qc, page.items);
      return page;
    },
    placeholderData: keepPreviousData,
    staleTime: 20_000,
    enabled: opts.enabled ?? true,
  });
}

/** The same catalog list, loaded one page at a time with offset paging (for long scrolling lists). */
export function useInfiniteTokens(query: Omit<TokenListQuery, "offset">, opts: { enabled?: boolean } = {}) {
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: [...PAGED_KEY, query] as const,
    queryFn: async ({ pageParam, signal }) => {
      const page = await api.get<TokenPage>("/tokens", { ...query, offset: pageParam }, signal);
      seedTokens(qc, page.items);
      return page;
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length > 0 && loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
    staleTime: 20_000,
    enabled: opts.enabled ?? true,
  });
}

/** Every token of the companies a search names, by issuer and chain, each with its last availability check (nothing without a search of 2 characters). */
export function useRepresentations(query: string, opts: { enabled?: boolean } = {}) {
  const text = query.trim();
  return useQuery({
    queryKey: qk.representations(text),
    queryFn: ({ signal }) => api.get<AssetRepresentationGroup[]>("/assets/representations", { query: text }, signal),
    enabled: (opts.enabled ?? true) && text.length >= 2,
    staleTime: 20_000,
    retry: false,
  });
}

export function useToken(chain: ChainKey | undefined, address: string | undefined, initialData?: Token) {
  return useQuery({
    queryKey: qk.token(chain ?? "", address ?? ""),
    queryFn: () => api.get<Token>(`/tokens/${chain}/${address}`),
    enabled: Boolean(chain && address) && address !== NATIVE,
    ...(initialData && { initialData }),
    // A list fills this cache with its rows, which don't say what the token was quoted at: those are asked for at once.
    staleTime: (query) => (query.state.data?.pricing ? 60_000 : 0),
    retry: false,
  });
}

/** Tokens that may be on different chains (a basket with lanes), sharing the per-token cache, and the ones that couldn't be read. */
export function useTokenLookups(refs: readonly { chain: ChainKey; address: string }[]) {
  const results = useQueries({
    queries: refs.map(({ chain, address }) => ({
      queryKey: qk.token(chain, address),
      queryFn: () => api.get<Token>(`/tokens/${chain}/${address}`),
      enabled: Boolean(address) && address !== NATIVE,
      staleTime: 60_000,
      retry: false,
    })),
  });
  return {
    tokens: results.flatMap((r) => (r.data ? [r.data] : [])),
    failed: refs.filter((_, i) => results[i]?.isError && !results[i].data),
    retry: () => {
      for (const r of results) if (r.isError) void r.refetch();
    },
  };
}

/** The same without the failures: unknown or still-loading tokens are left out. */
export const useTokensOnChains = (refs: readonly { chain: ChainKey; address: string }[]): Token[] => useTokenLookups(refs).tokens;

export interface AssetMeta {
  symbol: string;
  decimals: number;
  name: string;
  logoUrl: string | null;
  isNative: boolean;
}

/** Symbol and decimals for any asset id (native coin or token address), plus whether the lookup is still running. */
export function useAssetMetaState(chain: ChainKey, asset: string | null | undefined): { meta: AssetMeta | undefined; pending: boolean } {
  const isNative = asset === NATIVE;
  const token = useToken(chain, asset && !isNative ? asset : undefined);
  if (!asset) return { meta: undefined, pending: false };
  if (isNative) {
    const native = CHAINS[chain];
    return { meta: { symbol: native.nativeSymbol, decimals: native.nativeDecimals, name: native.nativeSymbol, logoUrl: null, isNative: true }, pending: false };
  }
  if (!token.data) return { meta: undefined, pending: token.isPending };
  const t = token.data;
  return { meta: { symbol: t.symbol, decimals: t.decimals, name: t.name, logoUrl: t.logoUrl, isNative: false }, pending: false };
}

/** Symbol and decimals for any asset id; `undefined` while unknown. */
export function useAssetMeta(chain: ChainKey, asset: string | null | undefined): AssetMeta | undefined {
  return useAssetMetaState(chain, asset).meta;
}

function patchCachedTokens(qc: QueryClient, chain: string, address: string, patch: Partial<Token>) {
  const patchPage = (page: TokenPage): TokenPage => ({
    ...page,
    items: page.items.map((t) => (t.chain === chain && t.address === address ? { ...t, ...patch } : t)),
  });
  qc.setQueryData<Token>(qk.token(chain, address), (old) => (old ? { ...old, ...patch } : old));
  qc.setQueriesData<TokenPage>({ queryKey: LIST_KEY }, (old) => (old ? patchPage(old) : old));
  qc.setQueriesData<InfiniteData<TokenPage>>({ queryKey: PAGED_KEY }, (old) => (old ? { ...old, pages: old.pages.map(patchPage) } : old));
}

export function useToggleFavorite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (t: { chain: ChainKey; address: string; favorite: boolean }) => api.patch<Token>(`/tokens/${t.chain}/${t.address}`, { favorite: t.favorite }),
    onMutate: (t) => patchCachedTokens(qc, t.chain, t.address, { favorite: t.favorite }),
    onError: (_e, t) => patchCachedTokens(qc, t.chain, t.address, { favorite: !t.favorite }),
    onSettled: () => invalidateTokenLists(qc),
  });
}

export function useRefreshToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (t: { chain: ChainKey; address: string }) => api.post<Token>(`/tokens/${t.chain}/${t.address}/refresh`),
    onSuccess: (token, t) => {
      qc.setQueryData(qk.token(t.chain, t.address), token);
      return invalidateTokenLists(qc);
    },
  });
}

export function useImportToken() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (v: { chain: ChainKey; address: string }) => api.post<Token>("/tokens/import", v),
    onSuccess: (token) => {
      qc.setQueryData(qk.token(token.chain, token.address), token);
      return invalidateTokenLists(qc);
    },
  });
}

export function useSyncTokens() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "nod" },
    mutationFn: (v: { chain?: ChainKey }) => api.post<{ added: number }>("/tokens/sync", v),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.tokensAll }),
  });
}

export const PLACEMENT_KEY = ["placement"] as const;

/** Where to buy an asset: every issuer's token on every chain, by the placement rules. Read-only. */
export function usePlacement(asked: PlacementRequest | null) {
  const { strategyId } = useBuySize();
  const req = asked && { ...asked, ...(strategyId && { strategyId }) };
  return useQuery({
    queryKey: [...PLACEMENT_KEY, req],
    queryFn: () => api.post<Placement>("/assets/placement", req),
    enabled: req !== null,
    staleTime: 30_000,
    retry: false,
  });
}

/** While a row waits for a measurement somebody asked for, the open list looks again, unless it is long: every page of it is read each time. */
export const catalogPollMs = (pages: readonly AssetCatalog[] | undefined): number | false =>
  pages && pages.length <= 4 && pages.some((page) => page.rows.some((r) => r.queued && r.wait?.why !== "budget")) ? 30_000 : false;

export type AssetListQuery = Pick<AssetCatalogQuery, "buyUsd"> & {
  [K in "kind" | "theme" | "q" | "underlyings" | "chains" | "issuers" | "buyable" | "maxCostPct" | "sort" | "desc"]?: NonNullable<AssetCatalogQuery[K]>;
};
const CATALOG_PAGE = 50;

/**
 * The asset catalog for browsing: one row per asset or metal issuer, priced for one buy of `buyUsd`, as many pages as were scrolled to.
 * Read-only. The rows of the same category stay while a word, a filter or the amount changes; another category starts empty.
 */
export function useAssetList(asked: AssetListQuery, opts: { enabled?: boolean } = {}) {
  const { strategyId } = useBuySize();
  const req = { ...asked, ...(strategyId && { strategyId }) };
  return useInfiniteQuery({
    queryKey: [...PLACEMENT_KEY, "catalog", req],
    queryFn: ({ pageParam, signal }) => api.get<AssetCatalog>("/assets/catalog", { ...req, limit: CATALOG_PAGE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const read = pages.length * CATALOG_PAGE;
      return last.rows.length > 0 && read < last.total ? read : undefined;
    },
    enabled: opts.enabled ?? true,
    refetchInterval: (q) => catalogPollMs(q.state.data?.pages),
    placeholderData: (previous) => {
      const first = previous?.pages[0];
      return first && first.kind === (req.kind ?? null) && first.theme === (req.theme ?? null) ? previous : undefined;
    },
    staleTime: 30_000,
    retry: false,
  });
}
