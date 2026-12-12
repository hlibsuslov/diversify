import { useState } from "react";
import { Link } from "react-router";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useExecutions } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { readSeen, unseenFailures, writeSeen } from "./attention";

/**
 * One small line at the top of Home while buys failed that the owner has not looked at yet. Opening them (Review) or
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
    <section aria-label={text} className="flex justify-center">
      <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-warning/30 bg-warning/8 py-0.5 pr-0.5 pl-3 text-sm">
        <TriangleAlertIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span className="truncate">{text}</span>
        <Link
          to="/activity?type=failed"
          onClick={markSeen}
          className="shrink-0 rounded-full px-2.5 py-1 font-medium outline-none hover:bg-warning/15 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {t("home.attention.review")}
        </Link>
        <button
          type="button"
          onClick={markSeen}
          aria-label={t("home.attention.dismiss")}
          title={t("home.attention.dismiss")}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-warning/15 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
    </section>
  );
}
