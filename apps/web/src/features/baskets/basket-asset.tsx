import { CircleAlertIcon, CircleDollarSignIcon, TriangleAlertIcon } from "lucide-react";
import { CASH } from "@diversify/shared";
import { TokenIcon } from "@/components/common/token-icon";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { type AssetFact, type AssetIssue, isWarning } from "./basket-facts";

export const issueColor = (issue: AssetIssue) => (isWarning(issue) ? "text-warning" : "text-destructive");

export function IssueIcon({ issue }: { issue: AssetIssue }) {
  const Icon = isWarning(issue) ? TriangleAlertIcon : CircleAlertIcon;
  return <Icon className="size-3.5 shrink-0" aria-hidden="true" />;
}

/** The asset's logo and symbol; one with a problem is marked in place, by colour and an icon (the words are on its own line). */
export function AssetName({ asset, mark = true }: { asset: AssetFact; mark?: boolean }) {
  const t = useT();
  const cash = asset.address === CASH;
  const issue = mark ? asset.issue : null;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", issue && issueColor(issue))}>
      {cash ? (
        <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <TokenIcon chain={asset.chain} asset={asset.address} symbol={asset.symbol} size="xs" />
      )}
      <span className="truncate">{cash ? t("baskets.bar.stablecoins") : asset.symbol || "…"}</span>
      {issue && <IssueIcon issue={issue} />}
    </span>
  );
}
