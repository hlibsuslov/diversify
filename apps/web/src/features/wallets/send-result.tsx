import { Link } from "react-router";
import { formatUnits, TERMINAL_STATUSES, type Execution, type Wallet } from "@diversify/shared";
import { Address } from "@/components/common/address";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { useExecutionAction } from "@/hooks/use-activity";
import { useTrackedWithdrawals } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Planned } from "./send-model";

export interface Sent extends Planned {
  queued: Execution;
}

const STEPS = ["queuedStep", "sentStep", "confirmedStep"] as const;

/**
 * Step "Result": queued → sent → confirmed for each transfer, from its execution, with the explorer link; a failed or stuck one
 * says why, and a failed one can be retried on its own. The window can be closed at any time: the transfers go on, and Activity
 * shows them.
 */
export function SendResult({ wallet, sent, live, error, onClose }: { wallet: Wallet; sent: Sent[]; live: boolean; error: string | null; onClose: () => void }) {
  const t = useT();
  const tracked = useTrackedWithdrawals(
    wallet.id,
    sent.map((s) => s.queued.id),
  );
  const action = useExecutionAction();
  const current = sent.map((s) => tracked.data?.find((e) => e.id === s.queued.id) ?? s.queued);
  const done = current.filter((e) => e.status === "confirmed").length;
  return (
    <div className="flex flex-col gap-5">
      {sent.length > 1 && (
        // One operation of several assets: how many went through; each one below on its own, a failed one retried on its own.
        <p className="text-sm font-medium" aria-live="polite">
          {t("wallets.transfer.groupProgress", { done, total: sent.length })}
        </p>
      )}
      <ul className="flex flex-col divide-y">
        {sent.map((s) => {
          const ex = tracked.data?.find((e) => e.id === s.queued.id) ?? s.queued;
          const failed = TERMINAL_STATUSES.includes(ex.status) && ex.status !== "confirmed";
          const stage = ex.status === "confirmed" ? 2 : ex.status === "signed" || ex.status === "submitted" ? 1 : 0;
          const amount = BigInt(ex.amountIn);
          return (
            <li key={ex.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2">
                <TokenIcon chain={wallet.chain} asset={s.asset} symbol={s.symbol} size="sm" />
                <span className="flex-1 font-medium tabular-nums">
                  {formatUnits(amount, s.decimals, 6)} {s.symbol}
                </span>
                {ex.txHash && <Address value={ex.txHash} chain={ex.chain} kind="tx" />}
              </div>
              {failed ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-sm text-danger">
                    {t("wallets.transfer.failedAsset", { symbol: s.symbol })}{" "}
                    {ex.fundsStatus === "NOT_SENT" ? t("wallets.transfer.nothingLeft") : t("wallets.transfer.beingChecked")}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    {ex.status === "failed" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={action.isPending}
                        onClick={() => action.mutate({ id: ex.id, action: "retry" }, { onSuccess: () => void tracked.refetch() })}
                      >
                        {t("wallets.transfer.retryThis")}
                      </Button>
                    )}
                    <details className="min-w-0 flex-1 text-xs text-muted-foreground">
                      <summary className="cursor-pointer select-none">{t("wallets.card.details")}</summary>
                      <p className="mt-1 break-words [overflow-wrap:anywhere]">
                        {ex.error ?? t(`status.execution.${ex.status}`)}
                        {ex.errorDetail ? ` (${ex.errorDetail})` : ""}
                      </p>
                    </details>
                  </div>
                </div>
              ) : (
                <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-label={t("wallets.transfer.progress")}>
                  {STEPS.map((key, i) => (
                    <li
                      key={key}
                      aria-current={i === stage ? "step" : undefined}
                      className={cn("flex items-center gap-1.5", i <= stage ? "text-foreground" : "text-muted-foreground")}
                    >
                      {i > 0 && <span aria-hidden="true" className={cn("h-px w-5", i <= stage ? "bg-foreground/40" : "bg-border")} />}
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 rounded-full",
                          i < stage || stage === 2 ? "bg-success" : i === stage ? "bg-primary motion-safe:animate-pulse" : "bg-border",
                        )}
                      />
                      {t(`wallets.transfer.${key}`)}
                    </li>
                  ))}
                </ol>
              )}
              {!failed && ex.error && <p className="text-xs text-muted-foreground">{t("wallets.transfer.stillWaiting", { reason: ex.error })}</p>}
              {amount < s.amount && <p className="text-xs text-muted-foreground">{t("wallets.transfer.sentMinusFee")}</p>}
            </li>
          );
        })}
      </ul>
      {error && (
        <FieldError role="alert">
          {t("wallets.transfer.someNotQueued")} {error}
        </FieldError>
      )}
      <p className="text-sm text-muted-foreground">{live ? t("wallets.transfer.closeContinues") : t("wallets.withdraw.noFundsMoved")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="outline">
          <Link to="/activity?type=withdraw" onClick={onClose}>
            {t("wallets.transfer.openActivity")}
          </Link>
        </Button>
        <Button onClick={onClose}>{t("common.done")}</Button>
      </div>
    </div>
  );
}
