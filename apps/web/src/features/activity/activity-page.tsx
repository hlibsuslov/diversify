import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { ChainKey, type BridgeOp, type Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { EmptyPage, EmptyState, ErrorPage } from "@/components/common/states";
import { PAGE as PAGE_COLUMN } from "@/components/layout/frame";
import { PageTitle, SubNav } from "@/components/layout/sub-nav";
import { says } from "@/features/live/toast-mood";
import { LaneProposalDialog } from "@/features/strategies/lane-proposal";
import { useExecutionAction, type ExecutionAction } from "@/hooks/use-activity";
import { useBridgeOps } from "@/hooks/use-bridges";
import { feedKey, useActivityFeed, type FeedItem } from "@/hooks/use-activity-feed";
import { useLookups } from "@/hooks/use-lookups";
import { useSettings } from "@/hooks/use-settings";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDayHeader } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { dayName, groupByDay, type Lookups } from "./activity-model";
import { BatchDetails, EntryDetails } from "./activity-details";
import { ActivityFilters, ANY, TYPES } from "./activity-filters";
import { ActivityMascot } from "./activity-mascot";
import type { ActivityView } from "./activity-scene";
import { ActivityRow } from "./activity-row";
import { BatchRow } from "./batch-row";
import { MoveRow } from "./move-row";
import { ResolveTransferDialog } from "./resolve-transfer-dialog";
import type { RowAction } from "./execution-actions";
import { SystemLog } from "./system-log";
import { TransferFilters, TransfersList } from "./transfers-view";

const PAGE = 30;
/** How far back a link to one entry is followed. */
const FOLLOW_PAGES = 10;

const ACTION_COPY: Record<ExecutionAction, { label: MessageKey; title: MessageKey; done: MessageKey }> = {
  retry: { label: "activity.retry", title: "activity.retryTitle", done: "activity.retryDone" },
  cancel: { label: "activity.cancelLabel", title: "activity.cancelTitle", done: "activity.cancelDone" },
  release: { label: "activity.release", title: "activity.releaseTitle", done: "activity.releaseDone" },
};

const viewOf = (params: URLSearchParams): ActivityView => (params.get("log") === "1" ? "log" : params.get("transfers") === "1" ? "transfers" : "feed");

/** The search string for one of the views, keeping the filters so going back to Operations finds them. */
function viewHref(params: URLSearchParams, view: ActivityView): string {
  const next = new URLSearchParams(params);
  next.delete("log");
  next.delete("transfers");
  if (view === "log") next.set("log", "1");
  if (view === "transfers") next.set("transfers", "1");
  const qs = next.toString();
  return qs ? `/activity?${qs}` : "/activity";
}

/** The switch between the three views, with the mascot at its left, in the column of the feed's icons. */
function ActivityHead({ params, view, feed }: { params: URLSearchParams; view: ActivityView; feed: ReturnType<typeof useActivityFeed> }) {
  const t = useT();
  const transfers = useBridgeOps();
  const settings = useSettings();
  // The tab appears with the first transfer or once bridging is allowed; a link that opens it keeps it.
  const hasTransfers = view === "transfers" || (transfers.data?.length ?? 0) > 0 || Boolean(settings.data?.crossChain.enabled);
  const tab = (to: ActivityView, label: string) => ({ to: viewHref(params, to), label, active: view === to });
  return (
    <div className="flex items-center gap-3">
      <ActivityMascot
        view={view}
        items={feed.isPending ? undefined : feed.items}
        filter={["type", "chain", "strategy"].flatMap((key) => params.get(key) ?? []).join()}
      />
      <SubNav
        className="max-sm:w-full"
        label={t("activity.view")}
        items={[
          tab("feed", t("activity.viewFeed")),
          ...(hasTransfers ? [tab("transfers", t("activity.viewTransfers"))] : []),
          tab("log", t("activity.systemLog")),
        ]}
      />
    </div>
  );
}

/**
 * Money movements day by day (Operations), the transfers between chains (`?transfers=1`, once there are any or bridging is allowed),
 * and the engine's own log (`?log=1`, where /events also lands). The filters stay in the URL (type, chain, strategy), so a link from
 * elsewhere opens a narrowed feed.
 */
export default function ActivityPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const view = viewOf(params);
  const showLog = view === "log";
  const showTransfers = view === "transfers";
  const type = TYPES.find((ty) => ty.value === params.get("type"))?.value ?? "all";
  const chainParam = ChainKey.safeParse(params.get("chain"));
  const chain = chainParam.success ? chainParam.data : undefined;
  const strategyId = params.get("strategy") ?? undefined;
  const [pages, setPages] = useState(1);
  const [pending, setPending] = useState<{ ex: Execution; action: ExecutionAction } | null>(null);
  // One entry open at a time, in place under its row. Rows render the live feed item, so a status that changes while it is
  // open shows there too.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);

  const feed = useActivityFeed({ type, chain, strategyId }, pages * PAGE);
  const lookups = useLookups();
  const strategies = useStrategies();
  const act = useExecutionAction();
  const filtered = type !== "all" || Boolean(chain) || Boolean(strategyId);
  // `?open=<id>`: a link from a notification or from a related entry opens that very row.
  const wanted = params.get("open");
  const [approving, setApproving] = useState<BridgeOp | null>(null);
  const [resolving, setResolving] = useState<BridgeOp | null>(null);
  const found = wanted ? feed.items.find((i) => feedKey(i).slice(2) === wanted) : undefined;
  useEffect(() => {
    if (!wanted || showLog || showTransfers || feed.isFetching) return;
    if (found) {
      setOpenKey(feedKey(found));
      const row = document.querySelector<HTMLElement>(`[data-feed-row$="-${CSS.escape(wanted)}"]`);
      row?.scrollIntoView({ block: "center" });
      row?.querySelector("button")?.focus({ preventScroll: true });
    } else if (feed.hasMore && pages < FOLLOW_PAGES) return setPages(pages + 1);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("open");
        return next;
      },
      { replace: true },
    );
  }, [wanted, found, showLog, showTransfers, feed.isFetching, feed.hasMore, pages, setParams]);

  function setParam(key: string, value: string | null) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!value || value === ANY) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
    setPages(1);
  }
  function clearFilters() {
    setParams({}, { replace: true });
    setPages(1);
  }

  const onAction = (ex: Execution, action: RowAction) => setPending({ ex, action });
  function toggle(key: string, row: HTMLElement) {
    anchor.current = { row, top: row.getBoundingClientRect().top };
    setOpenKey((k) => (k === key ? null : key));
  }
  // Opening a row below an open one folds that one at once; scroll by what it took, so the clicked row stays where it was.
  // Runs after every render, and acts only on the one a toggle caused.
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    if (!a?.row.isConnected) return;
    const shift = a.row.getBoundingClientRect().top - a.top;
    if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: "instant" });
  });

  return (
    <>
      <PageTitle>{t("nav.activity")}</PageTitle>
      <div className={cn(PAGE_COLUMN.feed, showLog && "gap-2 md:gap-3")}>
        <div className="flex flex-col gap-4">
          <ActivityHead params={params} view={view} feed={feed} />
          {showTransfers && <TransferFilters strategyId={strategyId} onStrategyChange={(id) => setParam("strategy", id)} />}
          {!showLog && !showTransfers && (
            <ActivityFilters
              type={type}
              chain={chain}
              strategyId={strategyId}
              strategies={strategies.data ?? []}
              total={feed.total}
              onChange={setParam}
              onClear={clearFilters}
            />
          )}
        </div>

        {showLog ? (
          <section aria-labelledby="system-log-title" className="contents">
            <h2 id="system-log-title" className="sr-only">
              {t("activity.systemLog")}
            </h2>
            <SystemLog />
          </section>
        ) : showTransfers ? (
          <TransfersList strategyId={strategyId} onStrategyChange={(id) => setParam("strategy", id)} />
        ) : feed.isPending ? (
          <FeedSkeleton />
        ) : feed.error ? (
          <ErrorPage error={feed.error} onRetry={feed.refetch} />
        ) : feed.items.length === 0 ? (
          <NothingHere onClear={filtered ? clearFilters : undefined} />
        ) : (
          <div className="flex flex-col gap-6" aria-busy={feed.isFetching}>
            <Feed
              items={feed.items}
              lookups={lookups}
              openKey={openKey}
              onToggle={toggle}
              onAction={onAction}
              onApprove={setApproving}
              onResolve={setResolving}
            />
            {feed.hasMore && (
              <Button variant="outline" className="self-center" onClick={() => setPages((p) => p + 1)} disabled={feed.isFetching}>
                {t("activity.showMore")}
              </Button>
            )}
          </div>
        )}

        <LaneProposalDialog op={approving} onClose={() => setApproving(null)} />
        <ResolveTransferDialog op={resolving} onClose={() => setResolving(null)} />
        <ConfirmDialog
          open={pending !== null}
          onOpenChange={(o) => !o && setPending(null)}
          title={pending ? t(ACTION_COPY[pending.action].title) : ""}
          description={
            pending?.ex.mode === "live" && pending.action !== "cancel"
              ? t("activity.liveWarning")
              : pending?.action === "cancel"
                ? t("activity.cancelWarning")
                : undefined
          }
          confirmLabel={pending ? t(ACTION_COPY[pending.action].label) : t("activity.confirm")}
          variant={pending?.action === "cancel" ? "warning" : pending?.ex.mode === "live" ? "destructive" : "default"}
          pending={act.isPending}
          onConfirm={async () => {
            if (!pending) return;
            await act.mutateAsync({ id: pending.ex.id, action: pending.action });
            toast.success(t(ACTION_COPY[pending.action].done), pending.action === "cancel" ? undefined : says("resume"));
          }}
        />
      </div>
    </>
  );
}

/** The entries under one header per day (Today, Yesterday, then dates), in the viewer's own time zone. */
function Feed({
  items,
  lookups,
  openKey,
  onToggle,
  onAction,
  onApprove,
  onResolve,
}: {
  items: FeedItem[];
  lookups: Lookups;
  openKey: string | null;
  onToggle: (key: string, row: HTMLElement) => void;
  onAction: (ex: Execution, action: RowAction) => void;
  onApprove: (op: BridgeOp) => void;
  onResolve: (op: BridgeOp) => void;
}) {
  const t = useT();
  const days = useMemo(() => groupByDay(items, (i) => i.at), [items]);
  const now = new Date();
  return (
    <div className="flex flex-col gap-6">
      {days.map((day) => {
        const name = dayName(day.key, now);
        const label =
          name.kind === "today" ? t("activity.today") : name.kind === "yesterday" ? t("activity.yesterday") : formatDayHeader(day.key, name.withYear);
        return (
          <section key={day.key} aria-labelledby={`day-${day.key}`} className="flex flex-col">
            <h2 id={`day-${day.key}`} className="border-b pb-2 text-sm font-medium text-muted-foreground">
              <time dateTime={day.key}>{label}</time>
            </h2>
            <ul className="flex flex-col divide-y divide-border/70">
              {day.items.map((item) => {
                const key = feedKey(item);
                // Another row opening folds this one at once (the page keeps the clicked row in place); its own toggle glides.
                const row = { open: openKey === key, instantClose: openKey !== null, onToggle: (el: HTMLElement) => onToggle(key, el) };
                if (item.kind === "move")
                  return <MoveRow key={key} move={item.move} at={item.at} lookups={lookups} onApprove={onApprove} onResolve={onResolve} {...row} />;
                return item.kind === "batch" ? (
                  <BatchRow
                    key={key}
                    batch={item.batch}
                    lookups={lookups}
                    onAction={onAction}
                    details={<BatchDetails batch={item.batch} lookups={lookups} onAction={onAction} />}
                    {...row}
                  />
                ) : (
                  <ActivityRow key={key} item={item} lookups={lookups} details={<EntryDetails item={item} lookups={lookups} onAction={onAction} />} {...row} />
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** An empty feed; with `onClear`, empty because of the filters. */
function NothingHere({ onClear }: { onClear: (() => void) | undefined }) {
  const t = useT();
  if (!onClear) return <EmptyPage title={t("activity.noActivity")} description={t("activity.noActivityDesc")} />;
  return (
    <EmptyState
      title={t("activity.nothingMatches")}
      description={t("activity.tryOther")}
      action={
        <Button variant="outline" onClick={onClear}>
          {t("tokens.page.clearFilters")}
        </Button>
      }
    />
  );
}

/** Rows of the same height as the real ones, so nothing jumps when the feed arrives. */
function FeedSkeleton() {
  const t = useT();
  return (
    <div className="flex flex-col" role="status" aria-label={t("activity.loading")}>
      <Skeleton className="mb-2 h-5 w-24" />
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex min-h-16 items-center gap-3 border-b border-border/70 py-3 pr-9 last:border-b-0">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-3 w-12" />
          </div>
        </div>
      ))}
    </div>
  );
}
