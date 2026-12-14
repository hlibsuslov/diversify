import { useState } from "react";
import { ChevronRightIcon, ScrollTextIcon } from "lucide-react";
import type { EventCategory, EventEntry } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyState, ErrorState } from "@/components/common/states";
import { EventLevelBadge } from "@/components/common/status-badges";
import { useEvents } from "@/hooks/use-events";
import { formatDateTime } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { EventLevel } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Log levels are technical identifiers and stay as they are in the log itself; only "All" is a word of the interface. */
const LEVELS: { value: EventLevel | "all"; label: string }[] = [
  { value: "all", label: "" },
  { value: "error", label: "Error" },
  { value: "warn", label: "Warn" },
  { value: "info", label: "Info" },
  { value: "debug", label: "Debug" },
];

function EventRow({ event }: { event: EventEntry }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const hasData = event.data !== null && Object.keys(event.data).length > 0;
  return (
    <li className={cn("flex flex-col gap-1 py-3", event.level === "error" && "-mx-3 rounded-lg bg-danger-soft/50 px-3")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <time dateTime={event.ts} className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatDateTime(event.ts)}
        </time>
        <EventLevelBadge level={event.level} />
        <span className="font-mono text-xs text-muted-foreground">{event.type}</span>
        {event.count !== undefined && event.count > 1 && (
          // One problem repeated: how often and until when, not twenty identical rows.
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("activity.log.repeated", { count: event.count, last: formatDateTime(event.lastTs ?? event.ts) })}
            {Array.isArray(event.data?.wallets) && event.data.wallets.length > 0 && t.plural("activity.log.repeatedWallets", event.data.wallets.length)}
          </span>
        )}
      </div>
      <p className="text-sm break-words [overflow-wrap:anywhere]">{event.message}</p>
      {hasData && (
        <div>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent"
          >
            <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden="true" />
            {t("activity.log.details")}
          </button>
          {open && (
            <pre className="mt-1.5 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {JSON.stringify(event.data, null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

/** The engine's own log: chain checks, decisions and errors. Live, newest first. */
export function SystemLog() {
  const t = useT();
  const [level, setLevel] = useState<EventLevel | "all">("all");
  const [category, setCategory] = useState<EventCategory | "all">("all");
  const events = useEvents(level === "all" ? undefined : level, category === "all" ? undefined : category);
  const rows = events.data?.pages.flat() ?? [];
  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup
        type="single"
        variant="outline"
        value={level}
        onValueChange={(v) => v && setLevel(v as EventLevel | "all")}
        aria-label={t("activity.log.filter")}
        className="self-start"
      >
        {LEVELS.map((l) => (
          <ToggleGroupItem key={l.value} value={l.value} className="px-2.5">
            {l.value === "all" ? t("tokens.filters.all") : l.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup
        type="single"
        variant="outline"
        value={category}
        onValueChange={(v) => v && setCategory(v as EventCategory | "all")}
        aria-label={t("activity.log.categoryFilter")}
        className="flex-wrap self-start"
      >
        {(["all", "financial", "system", "security", "debug"] as const).map((c) => (
          <ToggleGroupItem key={c} value={c} className="px-2.5">
            {c === "all" ? t("tokens.filters.all") : t(`activity.log.category.${c}`)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {events.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("activity.log.loading")}>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : events.isError ? (
        <ErrorState error={events.error} onRetry={() => void events.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={ScrollTextIcon} title={t("activity.log.empty")} description={level === "all" ? undefined : t("activity.log.emptyLevel")} />
      ) : (
        <>
          <ul className="divide-y divide-border/70">
            {rows.map((e) => (
              <EventRow key={e.id} event={e} />
            ))}
          </ul>
          {events.hasNextPage && (
            <Button variant="outline" className="self-center" onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
              {events.isFetchingNextPage && <Spinner data-icon="inline-start" />}
              {t("activity.log.older")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
