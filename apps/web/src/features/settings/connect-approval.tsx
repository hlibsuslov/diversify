import { useEffect, useRef } from "react";
import type { Settings } from "@diversify/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { CodeDisplay } from "@/components/ui/code-input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSettings } from "@/hooks/use-settings";
import { api, ApiError } from "@/lib/api";
import { DEVICE_CODE, typedCode } from "@/lib/code-entry";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import { focusStep } from "./connect-parts";
import type { DeviceAsking, useDeviceCode } from "./device-code";
import { GrantForm, type Granted } from "./grant-form";
import { sharedAsOwn } from "./key-bounds-model";
import { codeFromHash } from "./terminal-code";

/** The terminal asks every 2 seconds and the key is made when it does: the list is read again once it must be there. */
const COLLECTED_MS = 3_000;

/** A printed link (`#connect=CODE`) only asks who is there: nothing is given before the owner says so. */
export function useConnectLink(device: ReturnType<typeof useDeviceCode>) {
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const looked = useRef<string | null>(null);
  useEffect(() => {
    const linked = codeFromHash(hash, "connect");
    if (looked.current === linked) return;
    looked.current = linked;
    if (!linked) return;
    device.another();
    device.lookUp(linked);
    void navigate({ search, hash: "connect" }, { replace: true });
  }, [hash, search, device, navigate]);
}

/** Who asks, what the key may do, and the owner's yes. `onApproved`: the key's name, when it was asked for and by what name. */
export function ApprovalDialog({
  device,
  onApproved,
}: {
  device: ReturnType<typeof useDeviceCode>;
  onApproved: (name: string, since: string, asker: string) => void;
}) {
  const settings = useSettings().data;
  const approved = useRef(false);
  return (
    <Dialog open={device.asking !== null && settings !== undefined} onOpenChange={(open) => !open && device.close()}>
      <DialogContent
        className="max-h-[90dvh] scroll-pb-32 overflow-y-auto sm:max-w-lg"
        // Starts at the question, not at a choice that is already made.
        onOpenAutoFocus={(e) => {
          approved.current = false;
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        // After a yes the code field folds away: the focus goes on to the step that follows.
        onCloseAutoFocus={(e) => {
          if (!approved.current) return;
          e.preventDefault();
          focusStep();
        }}
      >
        {device.asking && settings && (
          <Approval
            key={device.asking.userCode}
            asking={device.asking}
            settings={settings}
            onDone={(name) => {
              approved.current = true;
              onApproved(name, device.asking?.startedAt ?? "", device.asking?.name ?? name);
              device.finish(name);
            }}
            onClose={device.close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ApprovalProps {
  asking: DeviceAsking;
  settings: Settings;
  onDone: (name: string) => void;
  onClose: () => void;
}

function Approval({ asking, settings, onDone, onClose }: ApprovalProps) {
  const t = useT();
  const qc = useQueryClient();
  const approve = useMutation({
    meta: { silent: true, answers: "connect" },
    // The variables hold the password: not kept once the dialog is closed.
    gcTime: 0,
    mutationFn: ({ password, ...key }: Granted) => api.post("/auth/device/approve", { userCode: asking.userCode, key, ...(password && { password }) }),
    onSuccess: (_, { name }) => {
      const read = () => void qc.invalidateQueries({ queryKey: qk.apiKeys });
      read();
      setTimeout(read, COLLECTED_MS);
      onDone(name);
    },
  });
  const unknown = approve.error instanceof ApiError && approve.error.code === "unknown_code";

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("settings.connect.title", { name: asking.name })}</DialogTitle>
        <DialogDescription>
          {t("settings.connect.compare", { ip: asking.ip, when: timeAgo(asking.startedAt) })}
          <CodeDisplay code={typedCode(asking.userCode, DEVICE_CODE)} format={DEVICE_CODE} className="mt-3 w-[calc(100%+2.5rem)]" />
        </DialogDescription>
      </DialogHeader>
      <GrantForm
        id="connect"
        start={{ name: asking.name.slice(0, 64), scope: asking.scope ?? "read", bounds: sharedAsOwn(settings) }}
        settings={settings}
        error={approve.error}
        problem={unknown ? t("settings.connect.unknownCode") : null}
        pending={approve.isPending}
        action={t("settings.connect.approve")}
        onSubmit={approve.mutate}
        onEdit={approve.reset}
        onClose={onClose}
      />
    </>
  );
}
