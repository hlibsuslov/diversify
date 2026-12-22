import type { ReactNode } from "react";
import { CircleCheckIcon, CircleXIcon, ClockIcon, TriangleAlertIcon } from "lucide-react";
import { transferErrorCode, type BridgeOp, type ChainKey } from "@diversify/shared";
import { Address } from "@/components/common/address";
import { ChainIcon } from "@/components/common/chain-icon";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { ModeTag } from "@/components/common/status-badges";
import { Button } from "@/components/ui/button";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatClock, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import type { Lookups } from "./activity-model";
import { ErrorLine, Facts, STACK, Summary } from "./activity-details";
import { FeedRow } from "./feed-row";
import { FeedLine, SignedAmount, StatusTag, type StatusLook } from "./feed-parts";
import { canResolve, isLaneTransfer, transferPhase, type TransferPhase } from "./transfer-model";

const LOOK: Record<TransferPhase, Pick<StatusLook, "tone" | "icon">> = {
  stopped: { tone: "warning", icon: TriangleAlertIcon },
  moving: { tone: "info", icon: ClockIcon },
  done: { tone: "success", icon: CircleCheckIcon },
  failed: { tone: "danger", icon: CircleXIcon },
  retried: { tone: "neutral", icon: ClockIcon },
};

/** The state in words and a colour: what waits for the owner or went wrong stands out, what is over is quiet. */
export const transferLook = (op: BridgeOp): StatusLook => ({
  ...LOOK[transferPhase(op)],
  label: op.state === "FAILED" && op.retry ? `activity.move.state.${op.retry === "pending" ? "retrying" : "retried"}` : `activity.transfers.state.${op.state}`,
});

/** The bridges the engine and the owner use, as the owner knows them. */
const PROVIDER: Record<string, string> = { relay: "Relay", "cctp-v2": "CCTP" };
const providerName = (op: BridgeOp) => {
  const id = op.plan.lane?.provider ?? op.adapter;
  return PROVIDER[id] ?? id;
};

/** Where the money goes: the source chain's mark and the destination's, one over the other's corner. */
export function RouteMark({ from, to }: { from: ChainKey; to: ChainKey }) {
  return (
    <span className="relative flex size-10 shrink-0" aria-hidden="true">
      <ChainIcon chain={from} size={26} className="absolute top-0 left-0 rounded-full ring-2 ring-background" />
      <ChainIcon chain={to} size={26} className="absolute right-0 bottom-0 rounded-full ring-2 ring-background" />
    </span>
  );
}

/** "Ethereum → Solana", read as "Ethereum to Solana". */
export function RouteName({ op }: { op: BridgeOp }) {
  const t = useT();
  return (
    <>
      {chainShortName(op.sourceChain)}
      <span aria-hidden="true"> → </span>
      <span className="sr-only"> {t("activity.arrowTo")} </span>
      {chainShortName(op.destChain)}
    </>
  );
}

/** The pieces of one transfer's row: who moved it (the engine for a strategy, or the owner by hand), how much, and how it stands. */
export function useTransferLine(op: BridgeOp, lookups: Lookups, when: "ago" | "clock", full = false) {
  const t = useT();
  const lane = isLaneTransfer(op);
  const source = lane ? (lookups.strategy(op.strategyId ?? null) ?? "") : (lookups.wallet(op.sourceWalletId)?.label ?? "");
  const look = transferLook(op);
  return {
    mark: <RouteMark from={op.sourceChain} to={op.destChain} />,
    title: <RouteName op={op} />,
    // Under the title, not beside it: on a phone the title needs the width, and the state is read first on this line.
    tags: (
      <>
        <StatusTag look={look} compact={!full && transferPhase(op) === "done"} />
        {op.mode === "paper" && <ModeTag mode="paper" />}
      </>
    ),
    who: (
      <span className="min-w-0 max-sm:line-clamp-2 max-sm:basis-full sm:truncate">
        {t(lane ? "activity.transfers.auto" : "activity.manual")}
        {source && ` · ${source}`}
      </span>
    ),
    amount: <SignedAmount chain={op.sourceChain} asset={op.sourceAsset} amount={op.amount} sign={null} short={!full} />,
    meta: when === "ago" ? timeAgo(op.createdAt) : formatClock(op.createdAt),
  };
}

interface RowProps {
  op: BridgeOp;
  lookups: Lookups;
  when: "ago" | "clock";
  open: boolean;
  onToggle: (button: HTMLElement) => void;
  details: ReactNode;
}

/** One transfer: its two chains, who moved it, the amount and where it stands; opens in place into its details. */
export function TransferRow({ op, lookups, when, open, onToggle, details }: RowProps) {
  const { tags, who, ...line } = useTransferLine(op, lookups, when);
  // On a phone the who-line drops under the tags rather than being cut to "Autom…".
  const sub = (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5">
      {tags}
      {who}
    </span>
  );
  return (
    <FeedRow open={open} instantClose={false} onToggle={onToggle} line={<FeedLine {...line} sub={sub} />} details={details} testId={`transfer-${op.id}`} />
  );
}

/** A transfer in full: the amount with its state and time, why it stopped, what it was, the transactions folded away, and the owner's way out. */
export function TransferDetails({ op, lookups, onResolve }: { op: BridgeOp; lookups: Lookups; onResolve: (op: BridgeOp) => void }) {
  const t = useT();
  const line = useTransferLine(op, lookups, "clock", true);
  const phase = transferPhase(op);
  const original = op.error ?? op.note;
  const strategy = isLaneTransfer(op) ? lookups.strategy(op.strategyId ?? null) : undefined;
  const facts: [string, ReactNode][] = [];
  if (strategy) facts.push([t("activity.details.strategy"), strategy]);
  if (!isLaneTransfer(op)) {
    facts.push([t("activity.details.from"), lookups.wallet(op.sourceWalletId)?.label ?? "—"]);
    facts.push([t("activity.details.to"), lookups.wallet(op.destWalletId)?.label ?? "—"]);
  }
  facts.push([t("activity.transfers.provider"), providerName(op)]);
  if (op.receivedAmount)
    facts.push([
      t("activity.transfers.received"),
      <SignedAmount key="received" chain={op.destChain} asset={op.destAsset} amount={op.receivedAmount} sign={null} />,
    ]);
  const txs = [
    ...op.sourceTxs.map((tx) => ({ chain: op.sourceChain, hash: tx.hash, label: t("activity.transfers.txSource", { chain: chainShortName(op.sourceChain) }) })),
    ...op.destTxs.map((tx) => ({ chain: op.destChain, hash: tx.hash, label: t("activity.transfers.txDest", { chain: chainShortName(op.destChain) }) })),
  ];
  return (
    <div className={STACK}>
      <Summary amount={line.amount} usd={null} status={line.tags} at={op.createdAt} />
      {original &&
        phase !== "retried" &&
        (phase === "stopped" || phase === "failed" ? (
          <ErrorLine text={original} tone="danger" over={phase === "failed"} code={op.dvfCode !== undefined ? op.dvfCode : transferErrorCode(op)} />
        ) : (
          <p className="break-words text-muted-foreground">{serverText(original)}</p>
        ))}
      <Facts rows={facts} />
      {txs.length > 0 && (
        <ExpandableDetails
          summary={t("activity.details.technical")}
          aside={<span className="text-xs tabular-nums">{txs.length}</span>}
          className="border-t border-foreground/10 pt-3"
        >
          <ul className="flex flex-col">
            {txs.map((tx) => (
              <li key={tx.hash} className="flex items-center justify-between gap-3 py-1">
                <span className="min-w-0 truncate text-muted-foreground">{tx.label}</span>
                <Address value={tx.hash} chain={tx.chain} kind="tx" head={8} tail={6} />
              </li>
            ))}
          </ul>
        </ExpandableDetails>
      )}
      {canResolve(op) && (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => onResolve(op)}>
            {t("activity.transfers.resolve.action")}
          </Button>
        </div>
      )}
    </div>
  );
}
