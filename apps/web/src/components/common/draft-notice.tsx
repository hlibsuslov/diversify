import { HistoryIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/common/notice";
import type { DraftNoticeState, DraftStatus } from "@/lib/drafts";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface Props {
  state: DraftNoticeState | null;
  /** The entity is saved on the server: a restored draft then "differs from the saved version". */
  hasSaved: boolean;
  /** The draft waiting for a decision moves money elsewhere (another wallet or destination): said in one line. */
  changesRouting?: boolean;
  onUse?: () => void;
  onDiscard?: () => void;
  onKeepMine?: () => void;
  onTakeOther?: () => void;
  className?: string;
}

/**
 * One compact Notice row for the draft of a form. Nothing here applies a draft to the server: only Save does. A restored draft is
 * discarded from the form's footer, next to Save; an older one waiting for a decision is used or discarded right here.
 */
export function DraftNotice({ state, hasSaved, changesRouting = false, onUse, onDiscard, onKeepMine, onTakeOther, className }: Props) {
  const t = useT();
  if (!state) return null;
  const discard = onDiscard && (
    <Button variant="ghost" onClick={onDiscard}>
      {t("drafts.discard")}
    </Button>
  );
  switch (state) {
    case "restored":
      return (
        <Notice
          data-draft="restored"
          icon={HistoryIcon}
          title={t("drafts.restored")}
          detail={hasSaved ? t("drafts.differs") : undefined}
          className={className}
        />
      );
    case "stale":
    case "found":
      return (
        <Notice
          data-draft={state}
          tone={state === "stale" ? "warning" : "info"}
          icon={HistoryIcon}
          title={state === "stale" ? t("drafts.stale") : t("drafts.found")}
          detail={changesRouting ? t("drafts.routing") : undefined}
          actions={
            <>
              {discard}
              <Button variant="outline" onClick={onUse}>
                {t("drafts.use")}
              </Button>
            </>
          }
          className={className}
        />
      );
    case "conflict":
      return (
        <Notice
          data-draft="conflict"
          tone="warning"
          title={t("drafts.otherTab")}
          actions={
            <>
              <Button variant="ghost" onClick={onKeepMine}>
                {t("drafts.keepMine")}
              </Button>
              <Button variant="outline" onClick={onTakeOther}>
                {t("drafts.useOther")}
              </Button>
            </>
          }
          className={className}
        />
      );
    case "failed":
      return <Notice data-draft="failed" tone="warning" title={t("drafts.failed")} detail={t("drafts.failedHint")} className={className} />;
  }
}

/** The quiet line by Save: whether the edit is kept as a draft right now. */
export function DraftStatusLine({ status, className }: { status: DraftStatus; className?: string }) {
  const t = useT();
  if (status === "idle" || status === "conflict" || status === "failed") return null;
  return (
    <p className={cn("flex items-center gap-2 text-muted-foreground", className)}>
      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", status === "saved" ? "bg-primary" : "bg-muted-foreground/50")} />
      {status === "saved" ? t("drafts.saved") : t("drafts.saving")}
    </p>
  );
}
