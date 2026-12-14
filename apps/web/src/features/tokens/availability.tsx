import type { TradabilitySummary, TradingStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { formatCompactUsd, timeAgo } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";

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
