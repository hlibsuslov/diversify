import type { ReactNode } from "react";
import { Link } from "react-router";
import { BanIcon, CircleCheckIcon, CircleXIcon, ClockIcon, ExternalLinkIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { explorerUrl, formatUnits, transferErrorCode, type ActivityMove, type BridgeOp, type ChainKey, type MoveStep } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { chainShortName } from "@/features/wallets/chain-names";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { formatClock, formatDateTime, formatMoveCost, formatPct, shortMiddle } from "@/lib/format";
import { useT, type MessageKey, type Translate } from "@/lib/i18n";
import type { Lookups } from "./activity-model";
import { ErrorLine, Facts, STACK } from "./activity-details";
import { FeedRow } from "./feed-row";
import { FeedLine, StatusTag, type StatusLook } from "./feed-parts";
import { moveCost, movePhase, moveSeconds, type MovePhase } from "./move-model";
import { ResumeTransfer } from "./resume-transfer";
import { canResolve, canResume } from "./transfer-model";
import { RouteName } from "./route-name";
import { RouteMark } from "./transfer-row";

export const MOVE_LOOK: Record<MovePhase, StatusLook> = {
  waits: { tone: "warning", icon: TriangleAlertIcon, label: "activity.move.state.waits" },
  moving: { tone: "info", icon: ClockIcon, label: "activity.move.state.moving" },
  arrived: { tone: "success", icon: CircleCheckIcon, label: "activity.move.state.arrived" },
  returned: { tone: "neutral", icon: Undo2Icon, label: "activity.move.state.returned" },
  needsYou: { tone: "warning", icon: TriangleAlertIcon, label: "activity.move.state.needsYou" },
  failed: { tone: "danger", icon: CircleXIcon, label: "activity.move.state.failed" },
  retrying: { tone: "info", icon: ClockIcon, label: "activity.move.state.retrying" },
  retried: { tone: "neutral", icon: Undo2Icon, label: "activity.move.state.retried" },
};
const PAPER_LOOK: StatusLook = { tone: "neutral", icon: BanIcon, label: "activity.paper" };

const STEP_LABEL: Record<MoveStep["key"], MessageKey> = {
  approved: "activity.move.step.approved",
  signed: "activity.move.step.signed",
  sent: "activity.move.step.sent",
  arrived: "activity.move.step.arrived",
  settled: "activity.move.step.settled",
  stopped: "activity.move.step.stopped",
  failed: "activity.move.step.failed",
};

export const duration = (t: Translate, seconds: number): string =>
  seconds < 90 ? t("activity.move.seconds", { n: seconds }) : t("activity.progress.minutes", { n: Math.round(seconds / 60) });

/** A move's amounts in its two coins, what it cost and how long it took. Each is null until it is known. */
function useMoveFigures(move: ActivityMove) {
  const { op, outcome } = move;
  const src = useAssetMetaState(op.sourceChain, op.sourceAsset).meta;
  const dst = useAssetMetaState(op.destChain, op.destAsset).meta;
  const back = outcome === "returned";
  const meta = back ? src : dst;
  const text = (amount: string, m: typeof src) => (m ? `${formatUnits(amount, m.decimals, 4)} ${m.symbol}` : null);
  return {
    sent: text(op.amount, src),
    received: op.receivedAmount !== null ? text(op.receivedAmount, meta) : null,
    cost: src && dst ? moveCost(move, src.decimals, dst.decimals) : null,
    seconds: moveSeconds(move),
  };
}

const costText = (t: Translate, cost: NonNullable<ReturnType<typeof moveCost>>) => {
  const text = `${formatMoveCost(cost.usd)} (${formatPct(cost.pct, { digits: cost.pct < 1 ? 2 : 1 })})`;
  return cost.estimate ? t("activity.move.about", { value: text }) : text;
};

interface RowProps {
  move: ActivityMove;
  at: string;
  lookups: Lookups;
  open: boolean;
  instantClose: boolean;
  onToggle: (button: HTMLElement) => void;
  onApprove: (op: BridgeOp) => void;
  onResolve: (op: BridgeOp) => void;
}

/** One move between a strategy's chains, where it happened in time. Never a deposit: its amount carries no plus. */
export function MoveRow({ move, at, lookups, onApprove, onResolve, ...row }: RowProps) {
  const t = useT();
  const { op } = move;
  const phase = movePhase(move);
  const f = useMoveFigures(move);
  const facts = [
    op.retry && t("activity.move.step.notThrough"),
    f.received && t(move.outcome === "returned" ? "activity.move.backGot" : "activity.move.got", { amount: f.received }),
    f.cost && !f.cost.estimate && t("activity.move.cost", { cost: costText(t, f.cost) }),
    f.cost?.estimate && (phase === "waits" || phase === "moving") && t("activity.move.cost", { cost: costText(t, f.cost) }),
    f.seconds !== null && duration(t, f.seconds),
    op.mode === "paper" && t("activity.paper"),
  ].filter(Boolean);
  return (
    <FeedRow
      {...row}
      testId={`move-${op.id}`}
      action={
        phase === "waits" && op.kind === "lane" ? (
          <Button size="sm" onClick={() => onApprove(op)}>
            {t("strategies.laneProposal.review")}
          </Button>
        ) : undefined
      }
      line={
        <FeedLine
          mark={<RouteMark from={op.sourceChain} to={op.destChain} />}
          title={<RouteName op={op} />}
          status={<StatusTag look={MOVE_LOOK[phase]} />}
          sub={<span className="min-w-0 truncate">{facts.length ? facts.join(" · ") : (lookups.strategy(op.strategyId ?? null) ?? "")}</span>}
          amount={f.sent}
          meta={formatClock(at)}
        />
      }
      details={<MoveDetails move={move} lookups={lookups} onResolve={onResolve} />}
    />
  );
}

function TxLink({ chain, hash }: { chain: ChainKey; hash: string }) {
  const t = useT();
  const short = <span className="font-mono text-xs">{shortMiddle(hash, 6, 4)}</span>;
  if (chain === "mock") return short;
  return (
    <a
      href={explorerUrl(chain, "tx", hash)}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`${t("explorer.openTx")} · ${chainShortName(chain)} · ${hash}`}
      className="inline-flex items-center gap-1 rounded-sm hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      {short}
      <ExternalLinkIcon className="size-3" aria-hidden="true" />
    </a>
  );
}

const LINK = "rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";

/** The move in full: its figures, the steps with their times and transactions, and the way to the deposit and the buy around it. */
function MoveDetails({ move, lookups, onResolve }: { move: ActivityMove; lookups: Lookups; onResolve: (op: BridgeOp) => void }) {
  const t = useT();
  const { op } = move;
  const phase = movePhase(move);
  const f = useMoveFigures(move);
  const source = chainShortName(op.sourceChain);
  const dest = chainShortName(op.destChain);
  const strategy = lookups.strategy(op.strategyId ?? null);

  const facts: [string, ReactNode][] = [];
  if (strategy) facts.push([t("activity.details.strategy"), strategy]);
  if (f.sent) facts.push([t("activity.move.sent"), `${f.sent} · ${source}`]);
  if (f.received) facts.push([t("activity.transfers.received"), `${f.received} · ${move.outcome === "returned" ? source : dest}`]);
  if (f.cost) facts.push([t("activity.move.costLabel"), costText(t, f.cost)]);
  if (f.seconds !== null) facts.push([t("activity.move.took"), duration(t, f.seconds)]);

  const sourceTx = op.sourceTxHash ?? op.sourceTxs.at(-1)?.hash ?? null;
  // The step a transaction is read with: its latest one on that chain.
  const reached = new Set(move.steps.map((s) => s.key));
  const sourceAt = reached.has("sent") ? "sent" : "signed";
  const destAt = reached.has("arrived") ? "arrived" : "settled";
  const txOf = (key: MoveStep["key"]) =>
    key === sourceAt && sourceTx ? (
      <TxLink chain={op.sourceChain} hash={sourceTx} />
    ) : key === destAt && op.destTxHash ? (
      <TxLink chain={op.destChain} hash={op.destTxHash} />
    ) : null;
  // Steps older than the event log keeps are gone; their transactions are still said.
  const loose = [
    sourceTx && !reached.has(sourceAt) ? { chain: op.sourceChain, hash: sourceTx, label: t("activity.transfers.txSource", { chain: source }) } : null,
    op.destTxHash && !reached.has(destAt) ? { chain: op.destChain, hash: op.destTxHash, label: t("activity.transfers.txDest", { chain: dest }) } : null,
  ].filter((x) => x !== null);
  const original = phase === "needsYou" || phase === "failed" ? (op.error ?? op.note) : null;

  return (
    <div className={STACK}>
      {original && <ErrorLine text={original} tone="danger" over={phase === "failed"} code={op.dvfCode !== undefined ? op.dvfCode : transferErrorCode(op)} />}
      {op.mode === "paper" && <StatusTag look={PAPER_LOOK} />}
      <Facts rows={facts} />
      {(move.steps.length > 0 || loose.length > 0) && (
        <section className="flex flex-col gap-1" aria-label={t("activity.details.steps")}>
          <h3 className="text-sm font-medium">{t("activity.details.steps")}</h3>
          <ol className="flex max-w-xl flex-col">
            {move.steps.map((s) => (
              <li key={s.key} className="grid min-h-7 grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3">
                <time dateTime={s.at} title={formatDateTime(s.at)} className="text-xs text-muted-foreground tabular-nums">
                  {new Date(s.at).toLocaleTimeString([], { hour12: false })}
                </time>
                <span className="min-w-0">
                  {t(s.key === "failed" && op.retry ? "activity.move.step.notThrough" : STEP_LABEL[s.key], {
                    chain: s.key === "arrived" || s.key === "settled" ? dest : source,
                  })}
                </span>
                {txOf(s.key)}
              </li>
            ))}
            {loose.map((tx) => (
              <li key={tx.hash} className="flex min-h-7 items-center justify-between gap-3">
                <span className="text-muted-foreground">{tx.label}</span>
                <TxLink chain={tx.chain} hash={tx.hash} />
              </li>
            ))}
          </ol>
        </section>
      )}
      {(move.depositIds.length > 0 || move.batchIds.length > 0 || op.buyExecutionId) && (
        <p className="flex flex-wrap gap-x-5 gap-y-1">
          {move.depositIds.map((id) => (
            <Link key={id} to={`/activity?type=deposit&open=${id}`} className={LINK}>
              {t("activity.move.fromDeposit")}
            </Link>
          ))}
          {move.batchIds.map((id) => (
            <Link key={id} to={`/activity?open=${id}`} className={LINK}>
              {t("activity.move.toBuy")}
            </Link>
          ))}
        </p>
      )}
      {(canResolve(op) || canResume(op)) && (
        <div className="flex justify-end gap-2">
          {canResolve(op) && (
            <Button size="sm" variant={canResume(op) ? "outline" : "default"} onClick={() => onResolve(op)}>
              {t("activity.transfers.resolve.action")}
            </Button>
          )}
          {canResume(op) && <ResumeTransfer op={op} />}
        </div>
      )}
    </div>
  );
}
