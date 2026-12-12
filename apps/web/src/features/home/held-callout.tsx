import { useState } from "react";
import { PauseCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useCancelHeld, useReleaseAll } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { toast } from "sonner";

/** One quiet line while executions wait after an emergency stop: what and why, then cancel (secondary) or release (primary), both confirmed. */
export function HeldCallout({ held, killSwitch, live }: { held: number; killSwitch: boolean; live: boolean }) {
  const t = useT();
  const [dialog, setDialog] = useState<"release" | "cancel" | null>(null);
  const release = useReleaseAll();
  const cancel = useCancelHeld();
  if (held === 0) return null;

  return (
    <>
      <section
        aria-label={t.plural("home.held.title", held)}
        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warning/30 bg-warning/8 py-1.5 pr-1.5 pl-3 text-sm"
      >
        <PauseCircleIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
        <p className="min-w-0 flex-1 truncate">
          <span className="font-medium">{t.plural("home.held.title", held)}</span>
          <span className="text-muted-foreground"> · {killSwitch ? t("home.held.createdOn") : t("home.held.createdWas")}</span>
        </p>
        <span className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setDialog("cancel")}>
            {t("home.held.cancelAll")}
          </Button>
          <Button size="sm" disabled={killSwitch} onClick={() => setDialog("release")} title={killSwitch ? t("home.held.resumeFirst") : undefined}>
            {t("home.held.releaseAll")}
          </Button>
        </span>
      </section>
      <ConfirmDialog
        open={dialog === "release"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t.plural("home.held.releaseTitle", held)}
        description={live ? t("home.held.releaseLive") : t("home.held.releasePaper")}
        confirmLabel={t("home.held.releaseAll")}
        destructive={live}
        pending={release.isPending}
        onConfirm={async () => {
          const { count } = await release.mutateAsync();
          toast.success(t.plural("home.held.released", count));
        }}
      />
      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t.plural("home.held.cancelTitle", held)}
        description={t("home.held.cancelDesc")}
        confirmLabel={t("home.held.cancelAll")}
        destructive
        pending={cancel.isPending}
        onConfirm={async () => {
          const { count } = await cancel.mutateAsync();
          toast.success(t.plural("home.held.cancelled", count));
        }}
      />
    </>
  );
}
