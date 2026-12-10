import { useState } from "react";
import { PauseCircleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useCancelHeld, useReleaseAll } from "@/hooks/use-activity";
import { useT } from "@/lib/i18n";
import { toast } from "sonner";

export function HeldCallout({ held, killSwitch, live }: { held: number; killSwitch: boolean; live: boolean }) {
  const t = useT();
  const [dialog, setDialog] = useState<"release" | "cancel" | null>(null);
  const release = useReleaseAll();
  const cancel = useCancelHeld();
  if (held === 0) return null;

  return (
    <>
      <Alert variant="warning" className="rounded-2xl px-4 py-3">
        <PauseCircleIcon />
        <AlertTitle className="text-sm font-semibold">{t.plural("home.held.title", held)}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {killSwitch ? t("home.held.createdOn") : t("home.held.createdWas")}
          </span>
          <span className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog("cancel")}>
              {t("home.held.cancelAll")}
            </Button>
            <Button size="sm" disabled={killSwitch} onClick={() => setDialog("release")} title={killSwitch ? t("home.held.resumeFirst") : undefined}>
              {t("home.held.releaseAll")}
            </Button>
          </span>
        </AlertDescription>
      </Alert>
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
