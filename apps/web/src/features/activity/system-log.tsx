import { useId, useState } from "react";
import { ChevronRightIcon, ScrollTextIcon, SearchXIcon } from "lucide-react";
import type { EventEntry } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/common/states";
import { BooksLine } from "@/features/books/books-status";
import { useEvents } from "@/hooks/use-events";
import { formatDateTime } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { CATEGORIES, impossiblePair, LEVEL_NAME, LEVELS, redactDetails, type CategoryFilter, type LevelFilter } from "./system-log-model";

const LEVEL_TONE = { error: "danger", warn: "warning", info: "info", debug: "neutral" } as const;
const FILTER_TRIGGER = "w-full min-w-0 bg-transparent dark:bg-transparent sm:w-auto";

/** The engine's message, its metadata and optional expandable details. */
function EventRow({ event }: { event: EventEntry }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hasData = event.data !== null && Object.keys(event.data).length > 0;
  return (
    <li className="min-w-0">
      <div className="grid min-h-9 grid-cols-[minmax(0,1fr)_1.75rem] items-center gap-x-2 gap-y-1 py-1.5 @3xl/log:grid-cols-[auto_3rem_minmax(0,1fr)_20%_1.75rem] @3xl/log:gap-x-3">
        <div className="col-start-1 row-start-1 min-w-0 @3xl/log:col-start-3">
          <p className="text-sm leading-snug wrap-anywhere">{serverText(event.message)}</p>
          {event.count !== undefined && event.count > 1 && (
            <p className="text-xs leading-tight text-muted-foreground tabular-nums">
              {t("activity.log.repeated", { count: event.count, last: formatDateTime(event.lastTs ?? event.ts) })}
              {Array.isArray(event.data?.wallets) && event.data.wallets.length > 0 && t.plural("activity.log.repeatedWallets", event.data.wallets.length)}
            </p>
          )}
        </div>
        <div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-tight text-muted-foreground @3xl/log:contents">
          <time dateTime={event.ts} className="font-mono tabular-nums @3xl/log:col-start-1 @3xl/log:row-start-1 @3xl/log:w-[15ch]">
            {formatDateTime(event.ts)}
          </time>
          <Badge
            variant={LEVEL_TONE[event.level]}
            data-slot="log-level"
            className="h-5 px-1.5 font-mono text-[0.65rem] uppercase @3xl/log:col-start-2 @3xl/log:row-start-1"
          >
            {event.level}
          </Badge>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 @3xl/log:col-start-4 @3xl/log:row-start-1">
            <span className="min-w-0 font-mono wrap-anywhere">{event.type}</span>
            {event.category && (
              <span>
                <span aria-hidden="true">· </span>
                {t(`activity.log.category.${event.category}`)}
              </span>
            )}
          </div>
        </div>
        {hasData && (
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={t("activity.log.details")}
            title={t("activity.log.details")}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((o) => !o)}
            className="col-start-2 row-start-1 size-7 text-muted-foreground @3xl/log:col-start-5"
          >
            <ChevronRightIcon className={cn("size-4 motion-safe:transition-transform", open && "rotate-90")} aria-hidden="true" />
          </Button>
        )}
      </div>
      {hasData && (
        <div id={detailsId} hidden={!open}>
          {open && (
            <pre className="mb-2 max-h-64 overflow-auto border-l-2 border-border py-1 pl-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground @3xl/log:ml-[10rem]">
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
  const levelDescription = level === "all" ? t("activity.log.levelExact") : t(`activity.log.levelHint.${level}`);
  const categoryDescription = category === "all" ? t("activity.log.categoryAny") : t(`activity.log.categoryHint.${category}`);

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
    <div className="@container/log flex flex-col gap-2">
      <BooksLine />
      <fieldset className="grid min-w-0 grid-cols-2 items-center gap-2 py-1 sm:flex sm:flex-wrap">
        <legend className="sr-only">{t("activity.log.filters")}</legend>
        <Select value={level} onValueChange={(v) => setLevel(v as LevelFilter)}>
          <SelectTrigger size="sm" aria-label={t("activity.log.level")} aria-describedby={levelHint} title={levelDescription} className={FILTER_TRIGGER}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value="all">{t("activity.log.allLevels")}</SelectItem>
            {LEVELS.map((l) => (
              <SelectItem key={l} value={l}>
                {LEVEL_NAME[l]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={category} onValueChange={(v) => setCategory(v as CategoryFilter)}>
          <SelectTrigger
            size="sm"
            aria-label={t("activity.log.categoryLabel")}
            aria-describedby={categoryHint}
            title={categoryDescription}
            className={FILTER_TRIGGER}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value="all">{t("activity.log.allCategories")}</SelectItem>
            {CATEGORIES.map((c) => (
              <SelectItem key={c} value={c}>
                {t(`activity.log.category.${c}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span id={levelHint} className="sr-only">
          {levelDescription}
        </span>
        <span id={categoryHint} className="sr-only">
          {categoryDescription}
        </span>
        {filtered && (
          <>
            <p className="text-xs text-muted-foreground sm:ml-2" aria-live="polite">
              {selectionText(t, level, category)}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-end sm:ml-auto"
              onClick={() => {
                setLevel("all");
                setCategory("all");
              }}
            >
              {t("activity.log.reset")}
            </Button>
          </>
        )}
      </fieldset>

      {events.isPending ? (
        <div className="flex flex-col gap-1.5" role="status" aria-label={t("activity.log.loading")}>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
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
          <ul className="divide-y divide-border/70 border-t border-border/70" aria-busy={events.isFetching}>
            {rows.map((e) => (
              <EventRow key={e.id} event={e} />
            ))}
          </ul>
          {events.hasNextPage && (
            <Button variant="ghost" size="sm" className="self-center" loading={events.isFetchingNextPage} onClick={() => void events.fetchNextPage()}>
              {t("activity.log.older")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
