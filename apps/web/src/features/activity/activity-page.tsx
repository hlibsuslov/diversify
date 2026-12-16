import { useState } from "react";
import { useSearchParams } from "react-router";
import { ActivityIcon, ArrowLeftRightIcon, ScrollTextIcon } from "lucide-react";
import { toast } from "sonner";
import { ChainKey, type Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ChainLabel } from "@/components/common/chain-icon";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { EmptyState, ErrorState } from "@/components/common/states";
import { PageTitle, Toolbar } from "@/components/layout/sub-nav";
import { useExecutionAction, type ExecutionAction } from "@/hooks/use-activity";
import { feedKey, useActivityFeed, type FeedType } from "@/hooks/use-activity-feed";
import { useLookups } from "@/hooks/use-lookups";
import { useStrategies } from "@/hooks/use-strategies";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { ActivityRow } from "./activity-row";
import { BatchRow } from "./batch-row";
import { SystemLog } from "./system-log";

const ANY = "all";
const PAGE = 30;
const TYPES: { value: FeedType; label: MessageKey }[] = [
  { value: "all", label: "activity.typeAll" },
  { value: "deposit", label: "activity.typeDeposit" },
  { value: "buy", label: "activity.typeBuy" },
  { value: "forward", label: "activity.typeForward" },
  { value: "withdraw", label: "activity.typeWithdraw" },
  { value: "failed", label: "activity.typeFailed" },
];

const ACTION_COPY: Record<ExecutionAction, { label: MessageKey; title: MessageKey; done: MessageKey }> = {
  retry: { label: "activity.retry", title: "activity.retryTitle", done: "activity.retryDone" },
  cancel: { label: "activity.cancelLabel", title: "activity.cancelTitle", done: "activity.cancelDone" },
  release: { label: "activity.release", title: "activity.releaseTitle", done: "activity.releaseDone" },
};

/**
 * One timeline for deposits, buys and transfers, and the engine's own log as a second view of the same page (`?log=1`,
 * where /events also lands). The switch names both views, so it reads as a choice between two lists rather than a link.
 */
export default function ActivityPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const showLog = params.get("log") === "1";
  const type = (TYPES.find((ty) => ty.value === params.get("type"))?.value ?? "all") as FeedType;
  const chainParam = ChainKey.safeParse(params.get("chain"));
  const chain = chainParam.success ? chainParam.data : undefined;
  const strategyId = params.get("strategy") ?? undefined;
  const [pages, setPages] = useState(1);
  const [pending, setPending] = useState<{ ex: Execution; action: ExecutionAction } | null>(null);

  const feed = useActivityFeed({ type, chain, strategyId }, pages * PAGE);
  const lookups = useLookups();
  const strategies = useStrategies();
  const act = useExecutionAction();
  const filtered = type !== "all" || Boolean(chain) || Boolean(strategyId);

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

  return (
    <>
      <PageTitle>{t("nav.activity")}</PageTitle>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 md:gap-8">
        <Toolbar
          nav={
            showLog ? (
              <p className="max-w-xl text-sm text-muted-foreground">{t("activity.log.intro")}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("activity.filter")}>
                <Select value={type} onValueChange={(v) => setParam("type", v)}>
                  <SelectTrigger className="w-44" aria-label={t("activity.type")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {TYPES.map((ty) => (
                        <SelectItem key={ty.value} value={ty.value}>
                          {t(ty.label)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Select value={chain ?? ANY} onValueChange={(v) => setParam("chain", v)}>
                  <SelectTrigger className="w-40" aria-label={t("wallets.chainLabel")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value={ANY}>{t("tokens.filters.allChains")}</SelectItem>
                      {ORDERED_CHAIN_KEYS.map((k) => (
                        <SelectItem key={k} value={k}>
                          <ChainLabel chain={k} short />
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {(strategies.data?.length ?? 0) > 1 && (
                  <Select value={strategyId ?? ANY} onValueChange={(v) => setParam("strategy", v)}>
                    <SelectTrigger className="w-48" aria-label={t("activity.strategy")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value={ANY}>{t("home.brief.all")}</SelectItem>
                        {(strategies.data ?? []).map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              </div>
            )
          }
        >
          <SegmentedControl
            size="default"
            role="radiogroup"
            aria-label={t("activity.view")}
            className="w-full sm:w-fit"
            value={showLog ? "log" : "feed"}
            onValueChange={(v) => setParam("log", v === "log" ? "1" : null)}
          >
            <SegmentedControlItem value="feed">
              <ArrowLeftRightIcon aria-hidden="true" className="max-sm:hidden" />
              {t("activity.viewFeed")}
            </SegmentedControlItem>
            <SegmentedControlItem value="log">
              <ScrollTextIcon aria-hidden="true" className="max-sm:hidden" />
              {t("activity.systemLog")}
            </SegmentedControlItem>
          </SegmentedControl>
        </Toolbar>

        {showLog ? (
          <section aria-labelledby="system-log-title" className="contents">
            <h2 id="system-log-title" className="sr-only">
              {t("activity.systemLog")}
            </h2>
            <SystemLog />
          </section>
        ) : feed.isPending ? (
          <div className="flex flex-col gap-2" role="status" aria-label={t("activity.loading")}>
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : feed.error ? (
          <ErrorState error={feed.error} onRetry={feed.refetch} />
        ) : feed.items.length === 0 ? (
          <EmptyState
            icon={ActivityIcon}
            title={filtered ? t("activity.nothingMatches") : t("activity.noActivity")}
            description={filtered ? t("activity.tryOther") : t("activity.noActivityDesc")}
            action={
              filtered ? (
                <Button variant="outline" onClick={() => setParams({}, { replace: true })}>
                  {t("tokens.page.clearFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="flex flex-col gap-4" aria-busy={feed.isFetching}>
            <ul className="divide-y divide-border/70">
              {feed.items.map((item) =>
                item.kind === "batch" ? (
                  <BatchRow key={feedKey(item)} batch={item.batch} onAction={(ex, action) => setPending({ ex, action })} />
                ) : (
                  <ActivityRow key={feedKey(item)} item={item} lookups={lookups} onAction={(ex, action) => setPending({ ex, action })} />
                ),
              )}
            </ul>
            {feed.hasMore && (
              <Button variant="outline" className="self-center" onClick={() => setPages((p) => p + 1)} disabled={feed.isFetching}>
                {t("activity.showMore")}
              </Button>
            )}
          </div>
        )}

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
          destructive={pending?.action === "cancel" || pending?.ex.mode === "live"}
          pending={act.isPending}
          onConfirm={async () => {
            if (!pending) return;
            await act.mutateAsync({ id: pending.ex.id, action: pending.action });
            toast.success(t(ACTION_COPY[pending.action].done));
          }}
        />
      </div>
    </>
  );
}
