import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { react } from "@/features/live/engine-news";
import { says } from "@/features/live/toast-mood";
import { useOverview } from "@/hooks/use-overview";
import { useSetKillSwitch, useSettings } from "@/hooks/use-settings";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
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
  const qc = useQueryClient();
  const mutation = useSetKillSwitch();
  const [target, setTarget] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const on = data?.killSwitch ?? false;
  const stopping = target ?? !on;

  async function confirm() {
    const done = () => {
      // The server holds it now, whether or not the settings could be read again: the banner this puts on every page says it.
      qc.setQueryData<Settings>(qk.settings, (old) => old && { ...old, killSwitch: stopping });
      if (stopping) return;
      react("resume");
      toast.success(t("killSwitch.resumed"), says("resume"));
    };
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
      variant={stopping ? "destructive" : "warning"}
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

export function KillBanner() {
  const { openDialog, dialog } = useKillSwitchDialog();
  const { data: overview } = useOverview();
  const t = useT();
  const held = overview?.counts.held ?? 0;
  return (
    <div className={cn(FRAME, "pt-4")}>
      <Notice
        role="alert"
        tone="danger"
        title={t("killSwitch.bannerTitle")}
        detail={held > 0 ? t.plural("killSwitch.bannerHeld", held) : t("killSwitch.bannerNew")}
        actions={
          <Button variant="ghost" onClick={openDialog}>
            <PlayIcon data-icon="inline-start" />
            {t("killSwitch.resume")}
          </Button>
        }
      />
      {dialog}
    </div>
  );
}
