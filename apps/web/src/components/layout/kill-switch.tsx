import { useState } from "react";
import { OctagonXIcon, PlayIcon, ShieldAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useOverview } from "@/hooks/use-overview";
import { useSetKillSwitch, useSettings } from "@/hooks/use-settings";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FRAME } from "./frame";

/**
 * Opens the stop / resume confirmation. Rendered both in the top bar and in the banner.
 * The target (stop or resume) is fixed when the dialog opens, so a retry never flips it. A failed request (a timeout
 * included) is not taken as done: the real state is read back first, and only a server that already holds the target
 * closes the dialog.
 */
export function useKillSwitchDialog() {
  const t = useT();
  const { data, refetch } = useSettings();
  const mutation = useSetKillSwitch();
  const [target, setTarget] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const on = data?.killSwitch ?? false;
  const stopping = target ?? !on;

  async function confirm() {
    const done = () => toast.success(stopping ? t("killSwitch.stopped") : t("killSwitch.resumed"));
    try {
      await mutation.mutateAsync({ on: stopping, ...(reason.trim() && stopping && { reason: reason.trim() }) });
      done();
    } catch (error) {
      const fresh = await refetch();
      if (fresh.data?.killSwitch === stopping) return done();
      throw error;
    }
  }

  const dialog = (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(next) => {
        if (next) return;
        setTarget(null);
        setReason("");
      }}
      title={stopping ? t("killSwitch.stopTitle") : t("killSwitch.resumeTitle")}
      description={stopping ? t("killSwitch.stopDesc") : t("killSwitch.resumeDesc")}
      confirmLabel={stopping ? t("killSwitch.stopConfirm") : t("killSwitch.resumeConfirm")}
      destructive={stopping}
      pending={mutation.isPending}
      onConfirm={confirm}
    >
      {stopping && (
        <Field>
          <FieldLabel htmlFor="kill-reason">{t("killSwitch.reasonLabel")}</FieldLabel>
          <Input
            id="kill-reason"
            value={reason}
            maxLength={200}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("killSwitch.reasonPlaceholder")}
            autoComplete="off"
          />
          <FieldDescription>{t("killSwitch.reasonHelp")}</FieldDescription>
        </Field>
      )}
    </ConfirmDialog>
  );
  return { on, openDialog: () => setTarget(!on), dialog, ready: Boolean(data) };
}

export function KillSwitchButton() {
  const { on, openDialog, dialog, ready } = useKillSwitchDialog();
  const t = useT();
  return (
    <>
      <Button
        variant={on ? "outline" : "destructive"}
        size="lg"
        disabled={!ready}
        onClick={openDialog}
        aria-label={on ? t("killSwitch.resumeConfirm") : t("killSwitch.stopTitle")}
        className="shrink-0"
      >
        {on ? <PlayIcon data-icon="inline-start" /> : <OctagonXIcon data-icon="inline-start" />}
        <span className="hidden sm:inline">{on ? t("killSwitch.resume") : t("killSwitch.stopTitle")}</span>
      </Button>
      {dialog}
    </>
  );
}

export function KillBanner() {
  const { openDialog, dialog } = useKillSwitchDialog();
  const { data: overview } = useOverview();
  const t = useT();
  const held = overview?.counts.held ?? 0;
  return (
    <div className={cn(FRAME, "pt-4")}>
      <Alert className="border-destructive bg-destructive text-destructive-foreground *:data-[slot=alert-description]:text-destructive-foreground/90">
        <ShieldAlertIcon />
        <AlertTitle className="text-sm font-semibold">{t("killSwitch.bannerTitle")}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{held > 0 ? t.plural("killSwitch.bannerHeld", held) : t("killSwitch.bannerNew")}</span>
          <Button size="sm" variant="secondary" onClick={openDialog}>
            <PlayIcon data-icon="inline-start" />
            {t("killSwitch.resume")}
          </Button>
        </AlertDescription>
      </Alert>
      {dialog}
    </div>
  );
}
