import { useState } from "react";
import type { BridgeOp, ChainKey } from "@diversify/shared";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { ResolveTransferDialog } from "@/features/activity/resolve-transfer-dialog";
import { chainShortName } from "@/features/wallets/chain-names";
import { useBridgeOps } from "@/hooks/use-bridges";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { formatClock, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { delayedTo, refundedTo, stuckLaneOps } from "./transit-model";

/** A stablecoin amount in dollars, null until the coin's decimals are known. */
function useUsd(op: BridgeOp, side: "sent" | "received"): string | null {
  const back = side === "received" && op.receivedAmount !== null;
  const meta = useAssetMetaState(op.sourceChain, op.sourceAsset).meta;
  return meta?.decimals === undefined ? null : formatUsd(Number(back ? op.receivedAmount : op.amount) / 10 ** meta.decimals);
}

function Delayed({ op }: { op: BridgeOp }) {
  const t = useT();
  const usd = useUsd(op, "sent");
  if (usd === null) return null;
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {t("strategies.lanes.delayed", { usd, chain: chainShortName(op.destChain), time: formatClock(op.createdAt) })}
    </p>
  );
}

function Refunded({ op }: { op: BridgeOp }) {
  const t = useT();
  const usd = useUsd(op, "received");
  if (usd === null) return null;
  return <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.refunded", { usd, chain: chainShortName(op.sourceChain) })}</p>;
}

/**
 * On a chain's row: a transfer to it that takes longer than its route usually does, or one that came back and is still owed.
 * `plain`: the row's own "in transit" line, shown while nothing is unusual.
 */
export function LaneTransit({ strategyId, chain, owed, plain }: { strategyId: string; chain: ChainKey; owed: boolean; plain: string | null }) {
  const ops = useBridgeOps().data ?? [];
  const delayed = delayedTo(ops, strategyId, chain, Date.now());
  const refunded = owed ? refundedTo(ops, strategyId, chain) : null;
  return (
    <>
      {delayed.length > 0
        ? delayed.map((op) => <Delayed key={op.id} op={op} />)
        : plain && <p className="text-xs text-muted-foreground tabular-nums">{plain}</p>}
      {refunded && <Refunded op={refunded} />}
    </>
  );
}

function Stuck({ op, onResolve }: { op: BridgeOp; onResolve: () => void }) {
  const t = useT();
  const usd = useUsd(op, "sent");
  const title = t("strategies.lanes.stuck", { usd: usd ?? "", chain: chainShortName(op.destChain) }).trim();
  return (
    <Notice
      role="region"
      aria-label={title}
      tone="warning"
      title={title}
      detail={t("strategies.lanes.stuckBody")}
      data-testid="lane-stuck-notice"
      actions={
        <Button variant="link" onClick={onResolve}>
          {t("activity.transfers.resolve.action")}
        </Button>
      }
    />
  );
}

/** "Needs you": a move between chains stopped. On Home every strategy's, on a strategy its own. */
export function LaneStuckNotice({ strategyId }: { strategyId?: string }) {
  const ops = useBridgeOps();
  const [resolving, setResolving] = useState<BridgeOp | null>(null);
  return (
    <>
      {stuckLaneOps(ops.data ?? [], strategyId).map((op) => (
        <Stuck key={op.id} op={op} onResolve={() => setResolving(op)} />
      ))}
      <ResolveTransferDialog op={resolving} onClose={() => setResolving(null)} />
    </>
  );
}
