import { useId, useState } from "react";
import { ChevronRightIcon, ScrollTextIcon, SearchXIcon } from "lucide-react";
import type { EventEntry } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterChoice, FilterChoices } from "@/components/common/filter-bar";
import { EmptyState, ErrorState } from "@/components/common/states";
import { EventLevelBadge } from "@/components/common/status-badges";
import { useEvents } from "@/hooks/use-events";
import { formatDateTime } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CATEGORIES, impossiblePair, LEVEL_NAME, LEVELS, redactDetails, type CategoryFilter, type LevelFilter } from "./system-log-model";

/** Time, level, source and category on one line, the engine's message as written under it, details on request. */
function EventRow({ event }: { event: EventEntry }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hasData = event.data !== null && Object.keys(event.data).length > 0;
  return (
    <li className={cn("flex flex-col gap-1 py-3", event.level === "error" && "-mx-3 rounded-lg bg-danger-soft/50 px-3")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <time dateTime={event.ts} className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatDateTime(event.ts)}
        </time>
        <EventLevelBadge level={event.level} />
        <span className="font-mono text-xs text-muted-foreground">{event.type}</span>
        {event.category && (
          <span className="text-xs text-muted-foreground">
            <span aria-hidden="true">· </span>
            {t(`activity.log.category.${event.category}`)}
          </span>
        )}
        {event.count !== undefined && event.count > 1 && (
          // One problem repeated: how often and until when, not twenty identical rows.
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("activity.log.repeated", { count: event.count, last: formatDateTime(event.lastTs ?? event.ts) })}
            {Array.isArray(event.data?.wallets) && event.data.wallets.length > 0 && t.plural("activity.log.repeatedWallets", event.data.wallets.length)}
          </span>
        )}
      </div>
      {/* The engine's own words, shown as written. */}
      <p className="text-sm break-words [overflow-wrap:anywhere]">{event.message}</p>
      {hasData && (
        <div>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((o) => !o)}
            className="-mx-1 inline-flex min-h-7 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden="true" />
            {t("activity.log.details")}
          </button>
          {open && (
            <pre id={detailsId} className="mt-1.5 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {JSON.stringify(redactDetails(event.data), null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

/** What the two filters keep, in one sentence, so "Warn" with "System health" says why each row is there. */
function selectionText(t: Translate, level: LevelFilter, category: CategoryFilter): string {
  const categoryName = category === "all" ? "" : t(`activity.log.category.${category}`);
  if (level !== "all" && category !== "all") return t("activity.log.showingBoth", { level: LEVEL_NAME[level], category: categoryName });
  if (level !== "all") return t("activity.log.showingLevel", { level: LEVEL_NAME[level] });
  return t("activity.log.showingCategory", { category: categoryName });
}

/**
 * The engine's own log: chain checks, decisions, sign-ins and errors, live and newest first. Two independent filters, each
 * one value at a time: the level (exactly that level) and the category (what the entry is about).
 */
export function SystemLog() {
  const t = useT();
  const [level, setLevel] = useState<LevelFilter>("all");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const levelHint = useId();
  const categoryHint = useId();
  const events = useEvents(level === "all" ? undefined : level, category === "all" ? undefined : category);
  const rows = events.data?.pages.flat() ?? [];
  const filtered = level !== "all" || category !== "all";
  const impossible = impossiblePair(level, category);

  const resetActions = (
    <div className="flex flex-wrap justify-center gap-2">
      {level !== "all" && (
        <Button variant="outline" onClick={() => setLevel("all")}>
          {t("activity.log.allLevelsAction")}
        </Button>
      )}
      {category !== "all" && (
        <Button variant="outline" onClick={() => setCategory("all")}>
          {t("activity.log.allCategoriesAction")}
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex min-w-0 flex-col gap-3 rounded-xl border p-3 sm:p-4">
        <legend className="sr-only">{t("activity.log.filters")}</legend>
        <div className="flex flex-col gap-1.5">
          <FilterChoices
            inline
            title={t("activity.log.level")}
            value={level}
            onChange={(v) => setLevel(v as LevelFilter)}
            describedBy={levelHint}
            className="flex-wrap"
          >
            <FilterChoice value="all">{t("activity.log.allLevels")}</FilterChoice>
            {LEVELS.map((l) => (
              <FilterChoice key={l} value={l} className="font-mono">
                {LEVEL_NAME[l]}
              </FilterChoice>
            ))}
          </FilterChoices>
          <p id={levelHint} className="text-xs text-muted-foreground sm:pl-23">
            {level === "all" ? t("activity.log.levelExact") : t(`activity.log.levelHint.${level}`)}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <FilterChoices
            inline
            title={t("activity.log.categoryLabel")}
            value={category}
            onChange={(v) => setCategory(v as CategoryFilter)}
            describedBy={categoryHint}
            className="flex-wrap"
          >
            <FilterChoice value="all">{t("activity.log.allCategories")}</FilterChoice>
            {CATEGORIES.map((c) => (
              <FilterChoice key={c} value={c}>
                {t(`activity.log.category.${c}`)}
              </FilterChoice>
            ))}
          </FilterChoices>
          <p id={categoryHint} className="text-xs text-muted-foreground sm:pl-23">
            {category === "all" ? t("activity.log.categoryAny") : t(`activity.log.categoryHint.${category}`)}
          </p>
        </div>
        {filtered && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <p className="text-sm" aria-live="polite">
              {selectionText(t, level, category)}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setLevel("all");
                setCategory("all");
              }}
            >
              {t("activity.log.reset")}
            </Button>
          </div>
        )}
      </fieldset>

      {events.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("activity.log.loading")}>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : events.isError ? (
        <ErrorState error={events.error} onRetry={() => void events.refetch()} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={SearchXIcon}
            title={t("activity.log.emptyFiltered")}
            description={
              impossible === "debugLevel"
                ? t("activity.log.impossibleDebugLevel", { category: t(`activity.log.category.${category as Exclude<CategoryFilter, "all">}`) })
                : impossible === "debugCategory"
                  ? t("activity.log.impossibleDebugCategory", { level: level === "all" ? "" : LEVEL_NAME[level] })
                  : t("activity.log.emptyFilteredDesc")
            }
            action={resetActions}
          />
        ) : (
          <EmptyState icon={ScrollTextIcon} title={t("activity.log.empty")} />
        )
      ) : (
        <>
          <ul className="divide-y divide-border/70" aria-busy={events.isFetching}>
            {rows.map((e) => (
              <EventRow key={e.id} event={e} />
            ))}
          </ul>
          {events.hasNextPage && (
            <Button variant="outline" className="self-center" loading={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>
              {t("activity.log.older")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
