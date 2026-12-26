import { toast } from "sonner";
import type { MeasureWait, Token, TradabilitySummary, TradingStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type CheckView, useAvailabilityCheck } from "@/hooks/use-availability-check";
import { formatClock, formatCompactUsd, timeAgo } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** How each state reads at a glance: what can be bought is green, what waits is amber, what is out of reach is red, and an unknown stays grey. */
const VARIANT: Record<TradingStatus, "success" | "warning" | "info" | "danger" | "neutral"> = {
  available_now: "success",
  available_from: "success",
  waiting_for_market: "warning",
  insufficient_liquidity: "warning",
  alternative_route: "info",
  restricted: "danger",
  data_unavailable: "neutral",
  not_checked: "neutral",
};

/** The order the states are offered in the filter. */
export const TRADING_STATUSES: readonly TradingStatus[] = [
  "available_now",
  "available_from",
  "waiting_for_market",
  "insufficient_liquidity",
  "alternative_route",
  "restricted",
  "data_unavailable",
  "not_checked",
];

/** The state in words; "Available from $X" names the size, and a token never checked says so instead of showing a number. */
export function statusLabel(t: Translate, summary: TradabilitySummary | null | undefined): string {
  if (!summary) return t("tokens.availability.state.not_checked");
  if (summary.status === "available_from" && summary.fromUsd !== null) return t("tokens.availability.from", { amount: formatCompactUsd(summary.fromUsd) });
  return t(`tokens.availability.state.${summary.status}`);
}

/** What the last check measured, for a tooltip or a line of detail. A size that never worked is not shown as zero. */
export function checkDetail(t: Translate, summary: TradabilitySummary | null | undefined): string {
  if (!summary) return t("tokens.availability.neverChecked");
  const sizes =
    summary.maxTradableUsd === null || summary.fromUsd === null
      ? t("tokens.availability.noSize")
      : summary.maxTradableUsd === summary.fromUsd
        ? t("tokens.availability.oneSize", { amount: formatCompactUsd(summary.fromUsd) })
        : t("tokens.availability.sizes", { from: formatCompactUsd(summary.fromUsd), to: formatCompactUsd(summary.maxTradableUsd) });
  return `${t("tokens.availability.checked", { when: timeAgo(summary.checkedAt) })}. ${sizes}`;
}

/** The state of one token as a badge; the check's time and sizes are its tooltip. */
export function TradingStatusBadge({ summary }: { summary: TradabilitySummary | null | undefined }) {
  const t = useT();
  const status = summary?.status ?? "not_checked";
  return (
    <Badge variant={VARIANT[status]} title={checkDetail(t, summary)} data-status={status}>
      {statusLabel(t, summary)}
    </Badge>
  );
}

/** What a check does until its answer: quotes, or waits and says for what. */
export function pendingLabel(t: Translate, wait: MeasureWait | null | undefined): string {
  if (wait?.why === "buys") return t("tokens.availability.pending.buys");
  if (wait?.until) return t("tokens.availability.pending.until", { at: formatClock(wait.until) });
  return t("tokens.availability.pending.running");
}

/** Why a check ended without an answer. */
export function failedReason(t: Translate, check: Pick<CheckView, "wait" | "refused">): string {
  if (check.refused) return check.refused;
  if (check.wait?.why === "buys") return t("tokens.availability.failed.buys");
  if (check.wait?.until) return t("tokens.availability.failed.budget", { at: formatClock(check.wait.until) });
  return t("tokens.availability.failed.noAnswer");
}

/** Starts a check and says why when it ends without an answer; what was known before stays shown. */
export async function checkAndTell(t: Translate, symbol: string, start: () => Promise<CheckView | null>): Promise<void> {
  const ended = await start();
  if (ended?.state === "failed") toast.warning(t("tokens.availability.failed.title", { symbol }), { description: failedReason(t, ended) });
}

/**
 * A row's availability, pressed to check that token now. Pointing at it or focusing it says what the last check found and starts
 * nothing: a mouse moved over a list would spend the requests real buys share. `className` gives it a width no answer changes.
 */
export function AvailabilityCell({ token, summary, className }: { token: Token; summary: TradabilitySummary | null | undefined; className?: string }) {
  const t = useT();
  const { check, pending, start } = useAvailabilityCheck(token.chain, token.address, "quick");
  const state = statusLabel(t, summary);
  const said = pending ? `${token.symbol}: ${pendingLabel(t, check?.wait)}` : check?.state === "done" ? `${token.symbol}: ${state}` : "";
  return (
    <span className={cn("flex", className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            // Not `disabled`: that would drop the keyboard's place in the list.
            aria-disabled={pending}
            aria-label={t("tokens.availability.checkToken", { symbol: token.symbol, state })}
            onClick={(e) => {
              e.stopPropagation();
              if (!pending) void checkAndTell(t, token.symbol, start);
            }}
            className="-mx-1 inline-flex h-6 max-w-[calc(100%+0.5rem)] items-center rounded-md px-1 outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            {pending ? (
              <Badge variant="neutral" data-status="checking" className="max-w-full shrink">
                <Spinner aria-hidden="true" />
                <span className="truncate">{pendingLabel(t, check?.wait)}</span>
              </Badge>
            ) : (
              // Never checked: the badge says what pressing it does, or nobody would know that it can be pressed.
              <Badge variant={summary ? VARIANT[summary.status] : "outline"} data-status={summary?.status ?? "not_checked"} className="max-w-full shrink">
                <span className="truncate">{summary ? state : t("tokens.availability.checkNow")}</span>
              </Badge>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent className="flex-col items-start gap-0.5" onClick={(e) => e.stopPropagation()}>
          <span>{checkDetail(t, summary)}</span>
          {!pending && <span className="opacity-70">{t("tokens.availability.press")}</span>}
        </TooltipContent>
      </Tooltip>
      {check && (
        <span role="status" className="sr-only">
          {said}
        </span>
      )}
    </span>
  );
}
