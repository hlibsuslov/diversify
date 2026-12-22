import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { BridgeOp } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { chainShortName } from "@/features/wallets/chain-names";
import { isLaneProposal, useBridgeOps, useLaneProposal } from "@/hooks/use-bridges";
import { useSettings } from "@/hooks/use-settings";
import { useStrategies } from "@/hooks/use-strategies";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { ApiError } from "@/lib/api";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";

/** A Relay quote is not signed past this age (the server's LANE_QUOTE_MAX_AGE_MS). */
const QUOTE_MAX_AGE_MS = 10 * 60_000;

const units = (amount: string, decimals: number): number => Number(amount) / 10 ** decimals;
const utc = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

/**
 * "Needs you": a strategy's first move between chains waits for the owner's approval (ADR 0005). On Home every strategy's, on a
 * strategy its own. Review opens the proposal with its exact numbers.
 */
export function LaneProposalNotice({ strategyId }: { strategyId?: string }) {
  const t = useT();
  const ops = useBridgeOps();
  const [open, setOpen] = useState<BridgeOp | null>(null);
  const waiting = (ops.data ?? []).filter((op) => isLaneProposal(op) && (!strategyId || op.strategyId === strategyId));
  const first = waiting[0];
  if (!first) return <LaneProposalDialog op={open} onClose={() => setOpen(null)} />;
  const title = waiting.length === 1 ? t("strategies.laneProposal.notice") : t("strategies.laneProposal.noticeMany", { count: waiting.length });
  return (
    <>
      <Notice
        role="region"
        aria-label={title}
        tone="warning"
        title={title}
        data-testid="lane-proposal-notice"
        actions={
          <Button variant="link" onClick={() => setOpen(first)}>
            {t("strategies.laneProposal.review")}
          </Button>
        }
      />
      <LaneProposalDialog op={open} onClose={() => setOpen(null)} />
    </>
  );
}

export function LaneProposalDialog({ op, onClose }: { op: BridgeOp | null; onClose: () => void }) {
  const t = useT();
  return (
    <Modal open={op !== null} onOpenChange={(next) => !next && onClose()} size="sm" title={t("strategies.laneProposal.title")}>
      {op && <ProposalBody key={op.id} op={op} onDone={onClose} />}
    </Modal>
  );
}

function ProposalBody({ op, onDone }: { op: BridgeOp; onDone: () => void }) {
  const t = useT();
  const settings = useSettings();
  const strategies = useStrategies();
  const { approve, decline } = useLaneProposal();
  const [failure, setFailure] = useState<string | null>(null);
  const src = useAssetMetaState(op.sourceChain, op.sourceAsset).meta;
  const dst = useAssetMetaState(op.destChain, op.destAsset).meta;
  const strategy = strategies.data?.find((s) => s.id === op.strategyId);
  const lane = op.plan.lane;
  // The owner approves exact numbers: nothing is shown (or approvable) before both coins' decimals are known.
  const srcDec = src?.decimals ?? 0;
  const dstDec = dst?.decimals ?? 0;
  const known = src?.decimals !== undefined && dst?.decimals !== undefined;
  const sent = units(op.amount, srcDec);
  const out = lane ? units(lane.quote.outAmount, dstDec) : sent;
  const floor = lane ? units(lane.quote.minOut, dstDec) : sent;
  // What the limit is held against, the network fee included; older proposals carry only the two amounts.
  const quoted = lane?.quote as { costUsd?: number; costPct?: number } | undefined;
  const fee = quoted?.costUsd ?? Math.max(0, sent - out);
  const feePct = quoted?.costPct ?? (sent > 0 ? (fee / sent) * 100 : 0);
  const limit = settings.data?.crossChain.maxBridgeFeePct;
  const now = Date.now();
  const expired = !lane || now - lane.quote.quotedAt > QUOTE_MAX_AGE_MS || now >= lane.quote.expiresAt * 1000;
  const validMin = lane ? Math.max(0, (Math.min(lane.quote.quotedAt + QUOTE_MAX_AGE_MS, lane.quote.expiresAt * 1000) - now) / 60_000) : 0;
  const address = (walletId: string) => strategy?.lanes.find((l) => l.walletId === walletId)?.address;
  const busy = approve.isPending || decline.isPending;

  async function act(kind: "approve" | "decline") {
    setFailure(null);
    try {
      await (kind === "approve" ? approve : decline).mutateAsync(op);
      toast.success(t(kind === "approve" ? "strategies.laneProposal.approved" : "strategies.laneProposal.declined"));
      onDone();
    } catch (err) {
      setFailure(err instanceof ApiError ? err.message : String(err));
    }
  }

  const row = (label: string, value: ReactNode, sub?: ReactNode) => (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[6.5rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-xs text-muted-foreground sm:text-sm">{label}</dt>
      <dd className="min-w-0 text-sm">
        <div className="break-words">{value}</div>
        {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
      </dd>
    </div>
  );
  const wallet = (walletId: string) => {
    const a = address(walletId);
    return a ? t("strategies.laneProposal.wallet", { address: shortMiddle(a) }) : null;
  };

  if (!known)
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  return (
    <div data-testid="lane-proposal" className="flex flex-col gap-3">
      {strategy && <p className="text-sm font-medium">{strategy.name}</p>}
      <dl className="divide-y divide-border/70">
        {row(t("strategies.laneProposal.moves"), `${sent.toFixed(2)} ${src?.symbol ?? ""}`.trim())}
        {row(t("strategies.laneProposal.from"), chainShortName(op.sourceChain), wallet(op.sourceWalletId))}
        {row(t("strategies.laneProposal.to"), chainShortName(op.destChain), wallet(op.destWalletId))}
        {row(t("strategies.laneProposal.arrives"), `≥ ${floor.toFixed(2)} ${dst?.symbol ?? ""}`.trim())}
        {op.usualSec !== undefined &&
          row(t("strategies.laneProposal.takes"), t("strategies.laneProposal.about", { min: Math.max(1, Math.ceil(op.usualSec / 60)) }))}
        {row(
          t("strategies.laneProposal.fee"),
          <>
            {formatUsd(fee)} · {formatPct(feePct, { digits: 2 })}
            {limit !== undefined && (
              <span className="text-muted-foreground"> · {t("strategies.laneProposal.limit", { pct: formatPct(limit, { digits: 1 }) })}</span>
            )}
          </>,
          lane &&
            (expired
              ? t("strategies.laneProposal.quoteExpired", { time: utc(lane.quote.quotedAt) })
              : t("strategies.laneProposal.quote", { time: utc(lane.quote.quotedAt), min: Math.floor(validMin) })),
        )}
        {row(t("strategies.laneProposal.why"), t("strategies.laneProposal.whyText", { chain: chainShortName(op.destChain) }))}
      </dl>
      <p className="text-xs text-muted-foreground">{t("strategies.laneProposal.later")}</p>
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={busy} onClick={() => act("decline")}>
          {decline.isPending && <Spinner />}
          {t("strategies.laneProposal.notNow")}
        </Button>
        <Button disabled={busy} onClick={() => act("approve")}>
          {approve.isPending && <Spinner />}
          {t("strategies.laneProposal.approve")}
        </Button>
      </div>
    </div>
  );
}
