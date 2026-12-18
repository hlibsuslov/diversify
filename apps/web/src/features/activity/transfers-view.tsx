import { useMemo, useState } from "react";
import { RouteIcon } from "lucide-react";
import type { BridgeOp } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/common/states";
import { useBridgeOps } from "@/hooks/use-bridges";
import { useLookups } from "@/hooks/use-lookups";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDayHeader } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { dayName, groupByDay } from "./activity-model";
import { ResolveTransferDialog } from "./resolve-transfer-dialog";
import { splitTransfers } from "./transfer-model";
import { TransferDetails, TransferRow } from "./transfer-row";

const ANY = "all";
const DAY_HEADER = "border-b pb-2 text-sm font-medium text-muted-foreground";

interface Props {
  strategyId: string | undefined;
  onStrategyChange: (id: string | null) => void;
}

/** The transfers of one strategy, or of all. */
function useShownTransfers(strategyId: string | undefined) {
  const ops = useBridgeOps();
  const all = ops.data;
  const shown = useMemo(() => (all ?? []).filter((op) => !strategyId || op.strategyId === strategyId), [all, strategyId]);
  return { ops, all: all ?? [], shown };
}

/** The strategy to look at, when there is more than one to choose from, and how many transfers that leaves. */
export function TransferFilters({ strategyId, onStrategyChange }: Props) {
  const t = useT();
  const strategies = useStrategies();
  const { all, shown } = useShownTransfers(strategyId);
  if (all.length === 0) return null;
  // One strategy gives nothing to choose between; a link that names one still shows it.
  const bySelect = (strategies.data?.length ?? 0) > 1 || Boolean(strategyId);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {bySelect ? (
        <Select value={strategyId ?? ANY} onValueChange={(v) => onStrategyChange(v === ANY ? null : v)}>
          <SelectTrigger className="w-full sm:w-56" aria-label={t("activity.strategy")}>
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
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground tabular-nums">{t.plural("activity.transfers.count", shown.length)}</span>
    </div>
  );
}

/**
 * The third view of Activity: every transfer between chains, the engine's own for a strategy and the owner's bridges. What needs the owner
 * and what is moving come first, the finished ones follow day by day. A stopped one opens into its reason and a way to settle it.
 */
export function TransfersList({ strategyId, onStrategyChange }: Props) {
  const t = useT();
  const lookups = useLookups();
  const { ops, all, shown } = useShownTransfers(strategyId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const { open, past } = useMemo(() => splitTransfers(shown), [shown]);
  const days = useMemo(() => groupByDay(past, (op) => op.createdAt), [past]);
  const now = new Date();

  const row = (op: BridgeOp, when: "ago" | "clock") => (
    <TransferRow
      key={op.id}
      op={op}
      lookups={lookups}
      when={when}
      open={openId === op.id}
      onToggle={() => setOpenId((current) => (current === op.id ? null : op.id))}
      details={<TransferDetails op={op} lookups={lookups} onResolve={(o) => setResolving(o.id)} />}
    />
  );

  return (
    <>
      {ops.isPending ? (
        <TransfersSkeleton />
      ) : ops.error ? (
        <ErrorState error={ops.error} onRetry={() => void ops.refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={RouteIcon}
          title={strategyId ? t("activity.transfers.noMatch") : t("activity.transfers.empty")}
          description={strategyId ? undefined : t("activity.transfers.emptyDesc")}
          action={
            strategyId ? (
              <Button variant="outline" onClick={() => onStrategyChange(null)}>
                {t("tokens.page.clearFilters")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-6" aria-busy={ops.isFetching}>
          {open.length > 0 && (
            <section aria-labelledby="transfers-open" className="flex flex-col">
              <h2 id="transfers-open" className={DAY_HEADER}>
                {t("activity.transfers.open")}
              </h2>
              <ul className="flex flex-col divide-y divide-border/70">{open.map((op) => row(op, "ago"))}</ul>
            </section>
          )}
          {days.map((day) => {
            const name = dayName(day.key, now);
            const label =
              name.kind === "today" ? t("activity.today") : name.kind === "yesterday" ? t("activity.yesterday") : formatDayHeader(day.key, name.withYear);
            return (
              <section key={day.key} aria-labelledby={`transfers-${day.key}`} className="flex flex-col">
                <h2 id={`transfers-${day.key}`} className={DAY_HEADER}>
                  <time dateTime={day.key}>{label}</time>
                </h2>
                <ul className="flex flex-col divide-y divide-border/70">{day.items.map((op) => row(op, "clock"))}</ul>
              </section>
            );
          })}
        </div>
      )}
      <ResolveTransferDialog op={all.find((op) => op.id === resolving) ?? null} onClose={() => setResolving(null)} />
    </>
  );
}

/** Rows of the same height as the real ones, so nothing jumps when the list arrives. */
function TransfersSkeleton() {
  const t = useT();
  return (
    <div className="flex flex-col" role="status" aria-label={t("activity.transfers.loading")}>
      <Skeleton className="mb-2 h-5 w-24" />
      {Array.from({ length: 4 }, (_, i) => (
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
