import { Link } from "react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { CHAINS, explorerUrl, formatUnits, type Execution, type Wallet } from "@diversify/shared";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { FinancialStatus, type FinancialState } from "@/components/common/financial-status";
import { Mascot } from "@/components/common/mascot";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { toned } from "@/features/live/toast-mood";
import { useExecutionAction } from "@/hooks/use-activity";
import { useTrackedWithdrawals } from "@/hooks/use-wallets";
import { formatFeeUsd, shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { Notice } from "@/components/common/notice";
import { StepActions } from "./send-step-actions";
import type { Destination } from "./send-recipient";
import { canRetry, feeText, sendMood, transferOutcome, transferPhase, type Planned, type TransferOutcome, type TransferPhase } from "./send-model";

export interface Sent extends Planned {
  queued: Execution;
}

const PHASE_STATE: Record<TransferPhase, FinancialState> = {
  queued: "processing",
  submitted: "processing",
  awaiting: "confirming",
  confirmed: "completed",
  not_sent: "failed",
  failed: "failed",
  unknown: "attention",
};

const PHASE_LABEL: Record<TransferPhase, MessageKey> = {
  queued: "wallets.transfer.phase.queued",
  submitted: "wallets.transfer.phase.submitted",
  awaiting: "wallets.transfer.phase.awaiting",
  confirmed: "wallets.transfer.phase.confirmed",
  not_sent: "wallets.transfer.phase.not_sent",
  failed: "wallets.transfer.phase.failed",
  unknown: "wallets.transfer.phase.unknown",
};

/** The headline of each outcome and the one sentence under it: did money move, and does the owner have to do anything. */
const OUTCOME_TEXT: Record<TransferOutcome, { title: MessageKey; body: MessageKey }> = {
  queued: { title: "wallets.transfer.outcome.queuedTitle", body: "wallets.transfer.outcome.inFlightBody" },
  submitted: { title: "wallets.transfer.outcome.submittedTitle", body: "wallets.transfer.outcome.inFlightBody" },
  awaiting: { title: "wallets.transfer.outcome.awaitingTitle", body: "wallets.transfer.outcome.inFlightBody" },
  confirmed: { title: "wallets.transfer.outcome.confirmedTitle", body: "wallets.transfer.outcome.confirmedBody" },
  partial: { title: "wallets.transfer.outcome.partialTitle", body: "wallets.transfer.outcome.partialBody" },
  not_sent: { title: "wallets.transfer.outcome.notSentTitle", body: "wallets.transfer.outcome.notSentBody" },
  failed: { title: "wallets.transfer.outcome.failedTitle", body: "wallets.transfer.outcome.failedBody" },
  unknown: { title: "wallets.transfer.outcome.unknownTitle", body: "wallets.transfer.outcome.unknownBody" },
};

/**
 * Step "Result": one headline for the whole send (in progress, done, partly done, not sent, failed, or unknown while the chain is
 * checked), then each asset with its own status, the explorer link and, where nothing can have left the wallet, a retry. A tick
 * appears only once the network has confirmed. The window can be closed any time: the transfers go on, and Activity shows them.
 */
export function SendResult({
  wallet,
  dest,
  sent,
  planned,
  live,
  error,
  onClose,
}: {
  wallet: Wallet;
  dest: Destination | undefined;
  sent: Sent[];
  /** How many assets the owner asked to send: more than `sent` when some could not be queued. */
  planned: number;
  live: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const tracked = useTrackedWithdrawals(
    wallet.id,
    sent.map((s) => s.queued.id),
  );
  const action = useExecutionAction();
  const current = sent.map((s) => tracked.data?.find((e) => e.id === s.queued.id) ?? s.queued);
  const phases = current.map(transferPhase);
  const outcome = transferOutcome(phases, Math.max(0, planned - sent.length));
  const done = phases.filter((p) => p === "confirmed").length;
  const text = OUTCOME_TEXT[outcome];
  const tone =
    outcome === "confirmed"
      ? "success"
      : outcome === "unknown" || outcome === "partial"
        ? "warning"
        : outcome === "failed" || outcome === "not_sent"
          ? "danger"
          : "info";
  const headline = t(outcome === "confirmed" && !live ? "wallets.transfer.outcome.simulatedTitle" : text.title, {
    done,
    total: Math.max(planned, sent.length),
  });
  const fees = current.filter((e) => e.feeNative !== null);
  const feeNative = fees.length === current.length && fees.length > 0 ? fees.reduce((n, e) => n + BigInt(e.feeNative ?? "0"), 0n) : null;
  const feeUsd = current.every((e) => e.feeUsd !== null) ? current.reduce((n, e) => n + (e.feeUsd ?? 0), 0) : null;
  const single = sent.length === 1 ? sent[0] : undefined;

  return (
    <div className="flex flex-col gap-3">
      <div aria-live="polite">
        <Notice
          tone={tone}
          figure={<Mascot mood={sendMood(outcome, current)} live className="-my-1.5 -ml-1 size-12" />}
          title={tone === "warning" || tone === "danger" ? toned(tone, headline) : headline}
          detail={outcome === "confirmed" && !live ? t("wallets.withdraw.noFundsMoved") : t(text.body)}
        />
        {single && (
          <p className="pl-14 text-2xl font-semibold tracking-tight tabular-nums wrap-anywhere">
            {formatUnits(BigInt(current[0]?.amountIn ?? single.amount), single.decimals, 6)} <span className="text-muted-foreground">{single.symbol}</span>
          </p>
        )}
      </div>

      <dl className="flex flex-col gap-1.5 text-sm">
        {dest && (
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">{t("wallets.transfer.recipient")}</dt>
            <dd className="min-w-0 text-right wrap-anywhere">
              <span className="font-medium">{dest.label}</span>
              <span className="ml-2 inline-block font-mono text-xs text-muted-foreground">{shortMiddle(dest.address, 6, 6)}</span>
            </dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">{t("wallets.transfer.network")}</dt>
          <dd>{chain.name}</dd>
        </div>
        {feeNative !== null && (
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">{t("wallets.transfer.feePaid")}</dt>
            <dd className="text-right tabular-nums">
              {feeText(feeNative, chain.nativeDecimals)} {chain.nativeSymbol}
              {feeUsd !== null && <span className="block text-xs text-muted-foreground">{formatFeeUsd(feeUsd)}</span>}
            </dd>
          </div>
        )}
      </dl>

      {/* What the keyboard reaches scrolls clear of the fixed strip below. */}
      <ul className="flex flex-col divide-y border-t [&_:is(a,button,summary)]:scroll-mb-20" aria-label={t("wallets.transfer.progress")}>
        {sent.map((s, i) => {
          const ex = current[i] ?? s.queued;
          const phase = phases[i] ?? "queued";
          const amount = BigInt(ex.amountIn);
          return (
            <li key={ex.id} data-phase={phase} className="flex flex-col gap-1 py-1">
              <div className="flex min-h-10 min-w-0 items-center gap-2">
                <TokenIcon chain={wallet.chain} asset={s.asset} symbol={s.symbol} size="sm" />
                <span className="min-w-0 flex-1 wrap-anywhere text-sm font-medium tabular-nums">
                  {formatUnits(amount, s.decimals, 6)} {s.symbol}
                </span>
                <FinancialStatus state={PHASE_STATE[phase]} className="max-w-[45%] shrink-0 text-xs [&>span]:whitespace-normal [&>span]:wrap-anywhere">
                  {t(PHASE_LABEL[phase])}
                </FinancialStatus>
                {ex.txHash && ex.chain !== "mock" && (
                  <Button asChild variant="ghost" size="icon" className="-mr-2 shrink-0 text-link">
                    <a
                      href={explorerUrl(ex.chain, "tx", ex.txHash)}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={`${t("wallets.transfer.viewExplorer")} · ${s.symbol}`}
                      title={t("wallets.transfer.viewExplorer")}
                    >
                      <ArrowUpRightIcon aria-hidden="true" />
                    </a>
                  </Button>
                )}
              </div>
              {amount < s.amount && <p className="text-xs text-muted-foreground">{t("wallets.transfer.sentMinusFee")}</p>}
              {(canRetry(ex) || ex.error) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  {canRetry(ex) && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={action.isPending}
                      onClick={() => action.mutate({ id: ex.id, action: "retry" }, { onSuccess: () => void tracked.refetch() })}
                    >
                      {t("wallets.transfer.retryThis")}
                    </Button>
                  )}
                  {ex.error && (
                    <ExpandableDetails summary={t("wallets.transfer.technicalDetails")} className="w-full text-xs" summaryClassName="text-xs">
                      <p className="font-mono text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">
                        {ex.errorCode ? `${ex.errorCode}: ` : ""}
                        {serverText(ex.error)}
                        {ex.errorDetail ? ` (${ex.errorDetail})` : ""}
                      </p>
                    </ExpandableDetails>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <FieldError role="alert">
          {t("wallets.transfer.someNotQueued")} {error}
        </FieldError>
      )}
      <StepActions>
        <Button asChild variant="outline" className="max-sm:text-center max-sm:leading-tight max-sm:whitespace-normal">
          <Link to="/activity?type=withdraw" onClick={onClose}>
            {t("wallets.transfer.openActivity")}
          </Link>
        </Button>
        <Button onClick={onClose}>{t("common.done")}</Button>
      </StepActions>
    </div>
  );
}
