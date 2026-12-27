import { useState } from "react";
import { CirclePlayIcon, PauseCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Notice } from "@/components/common/notice";
import { says } from "@/features/live/toast-mood";
import { useCancelHeld, useReleaseAll } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { toast } from "sonner";

/** One notice row while executions wait after an emergency stop: what and why, then cancel (secondary) or release (primary), both confirmed. */
export function HeldCallout({ held, killSwitch, live }: { held: number; killSwitch: boolean; live: boolean }) {
  const t = useT();
  const [dialog, setDialog] = useState<"release" | "cancel" | null>(null);
  const release = useReleaseAll();
  const cancel = useCancelHeld();
  if (held === 0) return null;

  return (
    <>
      <Notice
        role="region"
        aria-label={t.plural("home.held.title", held)}
        tone="warning"
        icon={PauseCircleIcon}
        title={t.plural("home.held.title", held)}
        detail={killSwitch ? t("home.held.createdOn") : t("home.held.createdWas")}
        actions={
          <>
            <Button variant="ghost" className="text-muted-foreground" onClick={() => setDialog("cancel")}>
              {t("home.held.cancelAll")}
            </Button>
            <Button disabled={killSwitch} onClick={() => setDialog("release")} title={killSwitch ? t("home.held.resumeFirst") : undefined}>
              {t("home.held.releaseAll")}
            </Button>
          </>
        }
      />
      <ConfirmDialog
        open={dialog === "release"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t.plural("home.held.releaseTitle", held)}
        description={live ? t("home.held.releaseLive") : t("home.held.releasePaper")}
        confirmLabel={t("home.held.releaseAll")}
        variant={live ? "destructive" : "default"}
        icon={CirclePlayIcon}
        pending={release.isPending}
        onConfirm={async () => {
          const { count } = await release.mutateAsync();
          toast.success(t.plural("home.held.released", count), says("resume"));
        }}
      />
      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t.plural("home.held.cancelTitle", held)}
        description={t("home.held.cancelDesc")}
        confirmLabel={t("home.held.cancelConfirm")}
        cancelLabel={t("common.back")}
        variant="warning"
        pending={cancel.isPending}
        onConfirm={async () => {
          const { count } = await cancel.mutateAsync();
          toast.success(t.plural("home.held.cancelled", count));
        }}
      />
    </>
  );
}
