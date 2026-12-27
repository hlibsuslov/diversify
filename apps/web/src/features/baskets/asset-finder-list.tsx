import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef } from "react";
import { ArrowDownIcon, ArrowUpIcon, InfoIcon } from "lucide-react";
import type { AssetCatalogRow } from "@diversify/shared";
import { sizeText } from "@/components/common/liquidity-chip-model";
import { Mascot } from "@/components/common/mascot";
import { ErrorState, RetryLine } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { COLUMNS, FinderRow, ROW, SkeletonRow } from "./asset-finder-row";
import { type Finder, type FinderSort, filterCount, NO_FILTERS } from "./asset-finder-state";

/** The arrows walk the rows; Home and End go to the ends of what is read. */
export function walkRows(e: KeyboardEvent, list: HTMLElement | null) {
  if (!list || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const rows = [...list.querySelectorAll<HTMLElement>("[data-asset]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : at + (e.key === "ArrowDown" ? 1 : -1);
  const row = rows[Math.max(0, Math.min(rows.length - 1, next))];
  if (!row) return;
  e.preventDefault();
  row.focus();
}

/** A column that sorts: up, down, then the list's own order again. */
function SortHead({
  by,
  sort,
  onSort,
  children,
  after,
}: {
  by: FinderSort["by"];
  sort: FinderSort | null;
  onSort: (s: FinderSort | null) => void;
  children: string;
  after?: ReactNode;
}) {
  const mine = sort?.by === by ? sort : null;
  const Arrow = mine?.desc ? ArrowDownIcon : ArrowUpIcon;
  return (
    <div role="columnheader" aria-sort={mine ? (mine.desc ? "descending" : "ascending") : "none"} className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => onSort(!mine ? { by, desc: false } : mine.desc ? null : { by, desc: true })}
        className={cn(
          "group/sort relative -mx-1 rounded-sm px-1 whitespace-nowrap outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
          mine && "text-foreground",
        )}
      >
        {children}
        <Arrow
          className={cn(
            "absolute top-1/2 left-full size-3.5 -translate-y-1/2",
            after && "ml-5",
            !mine && "opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60",
          )}
          aria-hidden="true"
        />
      </button>
      {after}
    </div>
  );
}

function Head({ finder, withIssuer }: { finder: Finder; withIssuer: boolean }) {
  const t = useT();
  const { sort } = finder.view;
  const onSort = (next: FinderSort | null) => finder.browse({ sort: next });
  return (
    <div
      role="row"
      className={cn(
        ROW,
        withIssuer ? COLUMNS.withIssuer : COLUMNS.plain,
        "sticky top-0 z-10 hidden h-9 border-b border-border/60 bg-popover text-xs text-muted-foreground @3xl:grid",
      )}
    >
      <SortHead by="name" sort={sort} onSort={onSort}>
        {t("baskets.finder.col.asset")}
      </SortHead>
      {withIssuer && <div role="columnheader">{t("baskets.finder.col.issuer")}</div>}
      <div role="columnheader">{t("baskets.finder.col.network")}</div>
      <SortHead
        by="cost"
        sort={sort}
        onSort={onSort}
        after={
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t("baskets.finder.costHint")}
                className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <InfoIcon className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("baskets.finder.costHint")}</TooltipContent>
          </Tooltip>
        }
      >
        {t("baskets.finder.col.cost")}
      </SortHead>
      <div role="columnheader" className="truncate">
        {t("baskets.finder.col.available", { usd: sizeText(finder.buyUsd) })}
      </div>
    </div>
  );
}

/** Nothing answers: what narrows the list can be taken off right here. */
function Nothing({ finder }: { finder: Finder }) {
  const t = useT();
  const { filters, kind, search } = finder.view;
  const action =
    filterCount(filters) > 0 ? (
      <Button variant="outline" onClick={() => finder.browse({ filters: NO_FILTERS })}>
        {t("baskets.finder.resetFilters")}
      </Button>
    ) : kind && search.trim() ? (
      <Button variant="outline" onClick={() => finder.browse({ kind: null, theme: null })}>
        {t("baskets.finder.searchAll")}
      </Button>
    ) : undefined;
  const asked = search.trim() !== "" || filterCount(filters) > 0;
  return (
    <div role="status" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center">
      <Mascot mood="look" live="once" className="size-16" />
      <div>
        <p className="font-medium">{t(asked ? "baskets.finder.none" : "baskets.finder.empty")}</p>
        {asked && !action && <p className="text-sm text-muted-foreground">{t("baskets.finder.noneHint")}</p>}
      </div>
      {action}
    </div>
  );
}

/** Reads the next page before the end of this one comes into view. */
function NextPage({ onReach, root }: { onReach: () => void; root: RefObject<HTMLElement | null> }) {
  const mark = useRef<HTMLDivElement>(null);
  const reach = useRef(onReach);
  reach.current = onReach;
  useEffect(() => {
    const el = mark.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && reach.current(), {
      root: root.current,
      rootMargin: "600px 0px",
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [root]);
  return <div ref={mark} aria-hidden="true" />;
}

/** The assets, one line each. It scrolls inside itself, so whatever it shows the window keeps its size. */
export function FinderList({
  finder,
  label,
  listRef,
  onPick,
}: {
  finder: Finder;
  label: string;
  listRef: RefObject<HTMLDivElement | null>;
  onPick: (row: AssetCatalogRow) => void;
}) {
  const t = useT();
  const { list, buyUsd, question } = finder;
  const pages = list.data?.pages;
  // A list that moved between two pages could name an asset twice.
  const rows = useMemo(() => [...new Map((pages ?? []).flatMap((p) => p.rows).map((r) => [r.id, r])).values()], [pages]);
  const withIssuer = finder.view.kind !== "crypto";
  const repricing = pages?.[0] !== undefined && pages[0].buyUsd !== buyUsd;
  const loading = list.isPending;

  // biome-ignore lint/correctness/useExhaustiveDependencies: another question starts at the top of its list
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [question]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {list.isError && pages && (
        <RetryLine
          className="shrink-0 px-3 pb-2"
          text={t(list.isFetchNextPageError ? "baskets.finder.moreFailed" : "baskets.finder.old")}
          onRetry={() => void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())}
        />
      )}
      <div
        ref={listRef}
        role="table"
        aria-label={label}
        aria-busy={list.isFetching}
        aria-rowcount={pages?.[0]?.total}
        onKeyDown={(e) => walkRows(e, listRef.current)}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
      >
        {list.isError && !pages ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} className="m-auto w-full max-w-md" />
        ) : !loading && rows.length === 0 ? (
          <Nothing finder={finder} />
        ) : (
          <>
            <Head finder={finder} withIssuer={withIssuer} />
            <div role="rowgroup" className={cn("transition-opacity", list.isPlaceholderData && !repricing && "opacity-60")}>
              {rows.map((r) => (
                <FinderRow key={r.id} row={r} buyUsd={buyUsd} withIssuer={withIssuer} repricing={repricing} onPick={onPick} />
              ))}
            </div>
            {loading && (
              <p role="status" className="sr-only">
                {t("common.loading")}
              </p>
            )}
            {(loading || list.isFetchingNextPage) && Array.from({ length: loading ? 14 : 3 }, (_, i) => <SkeletonRow key={i} withIssuer={withIssuer} />)}
            {list.hasNextPage && !list.isFetchingNextPage && !list.isError && <NextPage root={listRef} onReach={() => void list.fetchNextPage()} />}
          </>
        )}
      </div>
    </div>
  );
}
