import { useState } from "react";
import { Link } from "react-router";
import type { BridgeOp, Strategy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ModeTag } from "@/components/common/status-badges";
import { Button } from "@/components/ui/button";
import { ResolveTransferDialog } from "@/features/activity/resolve-transfer-dialog";
import { SignedAmount, StatusTag } from "@/features/activity/feed-parts";
import { canResolve, strategyTransfers, transferPhase } from "@/features/activity/transfer-model";
import { RouteName } from "@/features/activity/route-name";
import { transferLook } from "@/features/activity/transfer-row";
import { useBridgeOps } from "@/hooks/use-bridges";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { Heading } from "./strategy-ui";

/** How many of a strategy's transfers the overview lists; the rest is one link away. */
const SHOWN = 3;

/**
 * The strategy's recent lane transfers, those in flight or waiting for the owner first. Nothing for a strategy on one chain or one that
 * has not moved anything yet. A stopped transfer can be settled from here; the full list is in Activity.
 */
export function StrategyTransfers({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const hasLanes = strategy.state.lanes.length > 0;
  const ops = useBridgeOps({ enabled: hasLanes });
  const [resolving, setResolving] = useState<BridgeOp | null>(null);
  if (!hasLanes) return null;
  const { shown, total } = strategyTransfers(ops.data ?? [], strategy.id, SHOWN);
  if (shown.length === 0) return null;
  return (
    <section aria-label={t("strategies.lanes.transfers")} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <Heading>{t("strategies.lanes.transfers")}</Heading>
        {total > shown.length && (
          <Link
            to={`/activity?transfers=1&strategy=${encodeURIComponent(strategy.id)}`}
            className="rounded-sm text-xs text-muted-foreground underline-offset-3 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {t("strategies.lanes.allTransfers")}
          </Link>
        )}
      </div>
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {shown.map((op) => (
          <li key={op.id} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2 first:pt-0 last:pb-0">
            <span className="inline-flex min-w-0 items-center gap-2 font-medium">
              <span className="inline-flex -space-x-1.5" aria-hidden="true">
                <ChainIcon chain={op.sourceChain} size={18} className="rounded-full ring-2 ring-card" />
                <ChainIcon chain={op.destChain} size={18} className="rounded-full ring-2 ring-card" />
              </span>
              <span className="truncate">
                <RouteName op={op} />
              </span>
            </span>
            <span className="inline-flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <SignedAmount chain={op.sourceChain} asset={op.sourceAsset} amount={op.amount} sign={null} short className="font-medium" />
              <StatusTag look={transferLook(op)} compact={transferPhase(op) === "done"} />
              {op.mode === "paper" && <ModeTag mode="paper" />}
              <span className="text-xs text-muted-foreground tabular-nums max-sm:hidden">{timeAgo(op.createdAt)}</span>
              {canResolve(op) && (
                <Button size="sm" variant="outline" onClick={() => setResolving(op)}>
                  {t("activity.transfers.resolve.action")}
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <ResolveTransferDialog op={resolving} onClose={() => setResolving(null)} />
    </section>
  );
}
