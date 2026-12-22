import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { BridgeOp } from "@diversify/shared";
import { moveCost } from "@/features/activity/move-model";
import { LaneProposalDialog } from "@/features/strategies/lane-proposal";
import { chainShortName } from "@/features/wallets/chain-names";
import { isLaneProposal, useBridgeOps } from "@/hooks/use-bridges";
import { useStrategies } from "@/hooks/use-strategies";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { formatMoveCost } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { groupLine, moveNews, toastAmount } from "./toast-model";

/** Proposals the owner closed: the pop-up does not come back for them (Home and Activity still ask). */
const closedKey = (id: string) => `closed:${id}`;
const CLOSED = "diversify.toasts.closed";
const closed = (): string[] => {
  try {
    return JSON.parse(window.localStorage.getItem(CLOSED) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/**
 * A move waiting for approval keeps its pop-up until it is handled, on every screen and after a reload, and opens right from
 * it. It follows the list, not the stream, so one handled elsewhere goes away.
 */
export function LiveNotifications() {
  const t = useT();
  const ops = useBridgeOps();
  const strategies = useStrategies();
  const [reviewing, setReviewing] = useState<BridgeOp | null>(null);
  const shown = useRef(new Set<string>());
  const waiting = (ops.data ?? []).filter(isLaneProposal);
  const tokens = useTokensOnChains(
    waiting.flatMap((op) => [
      { chain: op.sourceChain, address: op.sourceAsset },
      { chain: op.destChain, address: op.destAsset },
    ]),
  );

  useEffect(() => {
    for (const op of waiting) {
      const src = tokens.find((x) => x.chain === op.sourceChain && x.address === op.sourceAsset);
      const dst = tokens.find((x) => x.chain === op.destChain && x.address === op.destAsset);
      const amount = src && toastAmount(op.amount, src.decimals, src.symbol);
      if (!amount || closed().includes(closedKey(op.id))) continue;
      const cost = dst ? moveCost({ op, outcome: null }, src.decimals, dst.decimals) : null;
      shown.current.add(op.id);
      toast.warning(t("live.moveApprove"), {
        id: `move:${op.id}`,
        duration: Infinity,
        description: groupLine([
          amount,
          `${chainShortName(op.sourceChain)} → ${chainShortName(op.destChain)}`,
          cost ? t("activity.move.cost", { cost: t("activity.move.about", { value: formatMoveCost(cost.usd) }) }) : null,
          strategies.data?.find((s) => s.id === op.strategyId)?.name,
        ]),
        action: {
          label: t("strategies.laneProposal.review"),
          onClick: (e) => {
            // It stays until the move is handled.
            e.preventDefault();
            setReviewing(op);
          },
        },
        onDismiss: () => window.localStorage.setItem(CLOSED, JSON.stringify([...closed(), closedKey(op.id)].slice(-100))),
      });
    }
    for (const id of shown.current) {
      const op = ops.data?.find((o) => o.id === id);
      if (op && isLaneProposal(op)) continue;
      shown.current.delete(id);
      // Its own news (arrived, needs you) takes the same pop-up over; one merely on its way needs none.
      if (!op || !moveNews(op)) toast.dismiss(`move:${id}`);
    }
  });

  return <LaneProposalDialog op={reviewing} onClose={() => setReviewing(null)} />;
}
