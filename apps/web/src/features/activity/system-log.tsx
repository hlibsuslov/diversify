import { useId, useState } from "react";
import { BugIcon, ChevronRightIcon, ScrollTextIcon, SearchXIcon } from "lucide-react";
import type { EventEntry } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterChoice, FilterChoices } from "@/components/common/filter-bar";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Notice } from "@/components/common/notice";
import { useEvents } from "@/hooks/use-events";
import { formatDateTime } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CATEGORIES, impossiblePair, LEVEL_NAME, LEVELS, redactDetails, type CategoryFilter, type LevelFilter } from "./system-log-model";

/** The engine's message, its metadata and optional expandable details. */
function EventRow({ event }: { event: EventEntry }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hasData = event.data !== null && Object.keys(event.data).length > 0;
  return (
    <li className="min-w-0">
      <Notice
        tone={event.level === "error" ? "danger" : event.level === "warn" ? "warning" : "info"}
        icon={event.level === "debug" ? BugIcon : undefined}
        title={event.message}
        detail={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
            <time dateTime={event.ts} className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatDateTime(event.ts)}
            </time>
            <span data-slot="log-level" className="font-mono uppercase">
              {event.level}
            </span>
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
        }
        actions={
          hasData && (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((o) => !o)}
              className="text-xs text-muted-foreground"
            >
              <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden="true" />
              {t("activity.log.details")}
            </Button>
          )
        }
      />
      {hasData && open && (
        <pre id={detailsId} className="ml-8 mb-2 max-h-64 overflow-auto font-mono text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {JSON.stringify(redactDetails(event.data), null, 2)}
        </pre>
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
        <Button variant="ghost" onClick={() => setLevel("all")}>
          {t("activity.log.allLevelsAction")}
        </Button>
      )}
      {category !== "all" && (
        <Button variant="ghost" onClick={() => setCategory("all")}>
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
