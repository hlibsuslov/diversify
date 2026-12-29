import { useState } from "react";
import { Link } from "react-router";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/common/notice";
import { useExecutions } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { errorCodeOf } from "@diversify/shared";
import { ErrorGroups } from "@/features/help/error-notice";
import { DAY_MS, isUnseen, readSeen, unseenFailures, writeSeen } from "./attention";

/**
 * A warning notice row at the top of Home while buys failed that the owner has not looked at yet. Opening them (Review) or
 * closing the line marks them seen; a new failure brings it back. Held executions have their own line (HeldCallout).
 */
export function AttentionNotice({ failed24h }: { failed24h: number }) {
  const t = useT();
  const failed = useExecutions({ status: "failed", limit: 100, offset: 0 }, { enabled: failed24h > 0 });
  const [seenAt, setSeenAt] = useState(() => (typeof localStorage === "undefined" ? 0 : readSeen(localStorage)));
  const now = Date.now();
  if (failed24h === 0) return null;
  // The line comes after the page: its place is kept, unless what failed may well have been seen already. On a phone the buttons are under the text.
  if (failed.isPending && now - seenAt > DAY_MS) return <Skeleton className="h-32 rounded-2xl sm:h-13" />;
  if (!failed.data) return null;
  const unseen = unseenFailures(failed.data.items, seenAt, now);
  if (unseen.count === 0) return null;
  // The same failure on several buys and chains reads once: "No route for this token ×3 · Solana, BNB Chain".
  const occurrences = failed.data.items
    .filter((e) => isUnseen(e.createdAt, seenAt, now))
    .map((e) => ({
      code: e.dvfCode !== undefined ? e.dvfCode : errorCodeOf(e.error, e.errorCode),
      chain: e.chain,
      at: e.updatedAt,
      detail: e.error,
      over: true,
    }));
  const markSeen = () => {
    writeSeen(localStorage, unseen.latest);
    setSeenAt(unseen.latest);
  };
  const text = t.plural("home.attention.failed", unseen.count);
  return (
    <Notice
      role="region"
      aria-label={text}
      tone="warning"
      title={text}
      detail={<ErrorGroups items={occurrences} className="mt-1" />}
      actions={
        <>
          <Button asChild variant="link">
            <Link to="/activity?type=failed" onClick={markSeen}>
              {t("home.attention.review")}
            </Link>
          </Button>
          <Button variant="ghost" size="icon" onClick={markSeen} aria-label={t("home.attention.dismiss")} title={t("home.attention.dismiss")}>
            <XIcon />
          </Button>
        </>
      }
    />
  );
}
