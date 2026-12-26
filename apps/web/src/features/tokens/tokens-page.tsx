import { useEffect, useMemo, useRef } from "react";
import { CoinsIcon, RefreshCwIcon, SearchXIcon } from "lucide-react";
import { toast } from "sonner";
import type { ChainKey, Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { DataPagination } from "@/components/common/data-pagination";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { SectionAction } from "@/features/strategies/strategies-section";
import { OldSources } from "@/components/common/catalog-sources";
import { EmptyState, ErrorState } from "@/components/common/states";
import { useSyncTokens, useTokens } from "@/hooks/use-tokens";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ImportTokenDialog } from "./import-token-dialog";
import { CompanyResults } from "./company-results";
import { TokenFilterBar } from "./token-filters";
import { TokenDialog } from "./token-dialog";
import { TokenTable } from "./token-table";
import { PAGE_SIZES } from "./page-size";
import { useListScroll } from "./use-list-scroll";
import { useTokenFilters } from "./use-token-filters";

function parseSelected(value: string | null): { chain: ChainKey; address: string } | null {
  if (!value) return null;
  const i = value.indexOf(":");
  return i > 0 ? { chain: value.slice(0, i) as ChainKey, address: value.slice(i + 1) } : null;
}

const lastPageOf = (total: number, size: number) => Math.max(0, Math.ceil(total / size) - 1);
/** How many rows the page from `offset` holds. */
const rowsOn = (offset: number, size: number, total: number) => Math.max(0, Math.min(size, total - offset));

export default function TokensPage() {
  const t = useT();
  const { filters, query, update, setPage, setPageSize, toggleSort, clear, restore, activeCount, panelCount, params, setParams } = useTokenFilters();
  const tokens = useTokens(query);
  const sync = useSyncTokens();
  const selected = parseSelected(params.get("token"));

  // Tags are read off the pages seen so far and kept, so narrowing the list does not shrink the tag menu.
  const seenTags = useRef(new Set<string>());
  const tags = useMemo(() => {
    for (const token of tokens.data?.items ?? []) for (const tag of token.tags) seenTags.current.add(tag);
    if (filters.tag) seenTags.current.add(filters.tag);
    return [...seenTags.current].sort();
  }, [tokens.data, filters.tag]);

  // An old link or a narrower set can point past the last page: go to the last page that has rows instead of an empty one.
  const lastPage = lastPageOf(tokens.data?.total ?? 0, filters.pageSize);
  const pastEnd = Boolean(tokens.data) && !tokens.isPlaceholderData && filters.page > lastPage;
  useEffect(() => {
    if (pastEnd) setPage(lastPage, { replace: true });
  }, [pastEnd, lastPage, setPage]);

  const offset = filters.page * filters.pageSize;
  const { listRef, resize } = useListScroll({ offset, limit: filters.pageSize, loading: tokens.isPlaceholderData, onResize: setPageSize });

  function open(token: Pick<Token, "chain" | "address">) {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("token", `${token.chain}:${token.address}`);
      return next;
    });
  }
  function close() {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("token");
      return next;
    });
  }

  // Up to 500 rows: they are drawn again only when what they show changes, not on each step of turning a page.
  // The kept rows call through this, so a click acts on the current address, not the one they were drawn at.
  const handlers = useRef({ toggleSort, open });
  handlers.current = { toggleSort, open };
  const selectedKey = params.get("token");
  const table = useMemo(
    () =>
      tokens.data && (
        <TokenTable
          tokens={tokens.data.items}
          sort={filters.sort}
          dir={filters.dir}
          onSort={(key) => handlers.current.toggleSort(key)}
          onOpen={(token) => handlers.current.open(token)}
          selected={selectedKey}
          availability={tokens.data.availability}
        />
      ),
    [tokens.data, filters.sort, filters.dir, selectedKey],
  );

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("strategies.nav.tokens")}</PageTitle>
      <SectionAction>
        <ImportTokenDialog defaultChain={filters.chain} onImported={open} />
        <Button
          variant="outline"
          size="lg"
          disabled={sync.isPending}
          title={t("tokens.page.sync")}
          onClick={() =>
            sync.mutate(
              { ...(filters.chain && { chain: filters.chain }) },
              { onSuccess: ({ added }) => toast.success(added > 0 ? t.plural("tokens.page.added", added) : t("tokens.page.upToDate")) },
            )
          }
        >
          {sync.isPending ? <Spinner /> : <RefreshCwIcon />}
          <span className="sr-only @5xl:not-sr-only">{t("tokens.page.sync")}</span>
        </Button>
      </SectionAction>
      <TokenFilterBar
        filters={filters}
        tags={tags}
        activeCount={activeCount}
        panelCount={panelCount}
        total={tokens.isError ? undefined : tokens.data?.total}
        counting={tokens.isPlaceholderData}
        onChange={update}
        onRestore={restore}
        onClear={clear}
        summary={
          tokens.data && tokens.data.items.length > 0 ? (
            <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
              {t.plural("tokens.page.count", tokens.data.total)}
              {tokens.isFetching && t("tokens.page.updating")}
            </p>
          ) : undefined
        }
      />
      <OldSources />
      <CompanyResults query={filters.q} assetClass={filters.assetClass} onOpen={open} />

      {tokens.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("tokens.page.loading")}>
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : tokens.isError ? (
        <ErrorState error={tokens.error} onRetry={() => void tokens.refetch()} />
      ) : tokens.data.items.length === 0 ? (
        activeCount > 0 ? (
          // The conditions stay listed above as chips; the way out is here, the search on its own when there is one.
          <EmptyState
            icon={SearchXIcon}
            title={t("tokens.page.noMatch")}
            description={filters.q ? t("tokens.page.noMatchSearch", { query: filters.q }) : t("tokens.page.noMatchDesc")}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {filters.q && panelCount > 0 && (
                  <Button variant="outline" onClick={() => update({ q: "" })}>
                    {t("tokens.page.clearSearch")}
                  </Button>
                )}
                <Button variant="outline" onClick={clear}>
                  {t.plural("tokens.filters.clear", activeCount)}
                </Button>
              </div>
            }
          />
        ) : (
          <EmptyState
            icon={CoinsIcon}
            title={t("tokens.page.emptyTitle")}
            description={t("tokens.page.emptyDesc")}
            action={
              <Button onClick={() => sync.mutate({})} disabled={sync.isPending}>
                {sync.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
                {t("tokens.page.sync")}
              </Button>
            }
          />
        )
      ) : (
        <div ref={listRef} className="flex scroll-mt-20 flex-col gap-3" aria-busy={tokens.isFetching}>
          {/* Rows of the previous sort stay until the new ones arrive; a slow answer dims them so the click never looks ignored. */}
          <div className={cn("transition-opacity duration-150", tokens.isPlaceholderData && "opacity-60 delay-200")}>{table}</div>
          {/* Stays at the foot of the screen (above the phone's tab bar), so no page turn needs a scroll through the rows. */}
          <DataPagination
            className="sticky bottom-[calc(3.7rem+env(safe-area-inset-bottom))] z-20 border-t border-border/60 bg-background/95 py-2 backdrop-blur-md md:bottom-0"
            offset={offset}
            limit={filters.pageSize}
            // While the next rows are on the way the old ones are still listed: count what the new page will hold.
            count={tokens.isPlaceholderData ? rowsOn(offset, filters.pageSize, tokens.data.total) : tokens.data.items.length}
            total={tokens.data.total}
            onChange={(next) => setPage(next / filters.pageSize)}
            limits={PAGE_SIZES}
            onLimitChange={resize}
          />
        </div>
      )}
      <TokenDialog chain={selected?.chain ?? null} address={selected?.address ?? null} onClose={close} />
    </div>
  );
}
