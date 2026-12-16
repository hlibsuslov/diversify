import { useState } from "react";
import { Link } from "react-router";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/common/notice";
import { useExecutions } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { readSeen, unseenFailures, writeSeen } from "./attention";

/**
 * A warning notice row at the top of Home while buys failed that the owner has not looked at yet. Opening them (Review) or
 * closing the line marks them seen; a new failure brings it back. Held executions have their own line (HeldCallout).
 */
export function AttentionNotice({ failed24h }: { failed24h: number }) {
  const t = useT();
  const failed = useExecutions({ status: "failed", limit: 100, offset: 0 }, { enabled: failed24h > 0 });
  const [seenAt, setSeenAt] = useState(() => (typeof localStorage === "undefined" ? 0 : readSeen(localStorage)));
  if (failed24h === 0 || !failed.data) return null;
  const unseen = unseenFailures(failed.data.items, seenAt, Date.now());
  if (unseen.count === 0) return null;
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
      actions={
        <>
          <Button asChild variant="outline">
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
