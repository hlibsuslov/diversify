import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DeviceLoginRequest, Settings } from "@diversify/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useSettings } from "@/hooks/use-settings";
import { api, ApiError } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import { GrantForm, type Granted } from "./grant-form";
import { sharedAsOwn } from "./key-bounds-model";
import { codeFromHash, pageFor } from "./terminal-code";

type Asking = DeviceLoginRequest & { userCode: string };
/** The terminal asks every 2 seconds and the key is made when it does: the list is read again once it must be there. */
const COLLECTED_MS = 3_000;

/** Gives a terminal or an agent the API key it asks for: its code, then who asks, what the key may do, and the owner's yes. */
export function ConnectByCode() {
  const t = useT();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [asking, setAsking] = useState<Asking | null>(null);
  const settings = useSettings().data;
  const look = useMutation({
    meta: { silent: true },
    mutationFn: (userCode: string) => api.post<DeviceLoginRequest>("/auth/device/lookup", { userCode }),
    onSuccess: (found, userCode) => {
      if (found.grant === "key") setAsking({ ...found, userCode });
      else void navigate(pageFor("session", userCode));
    },
  });

  // The link only asks who is there: nothing is given before the owner says so.
  const { mutate } = look;
  const looked = useRef<string | null>(null);
  useEffect(() => {
    const linked = codeFromHash(hash, "connect");
    if (looked.current === linked) return;
    looked.current = linked;
    if (!linked) return;
    setCode(linked);
    mutate(linked);
    void navigate({ hash: "connect" }, { replace: true });
  }, [hash, mutate, navigate]);

  const problem = look.error && (look.error instanceof ApiError && look.error.code === "unknown_code" ? t("settings.connect.unknownCode") : look.error.message);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.trim() && !look.isPending) look.mutate(code.trim());
  }

  return (
    <>
      <form onSubmit={submit} noValidate>
        <Field data-invalid={look.isError || undefined}>
          {/* The step above already names it. */}
          <FieldLabel htmlFor="connect-code" className="sr-only">
            {t("settings.connect.code")}
          </FieldLabel>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="connect-code"
              size="xl"
              className="font-mono tracking-widest uppercase sm:max-w-56"
              placeholder="XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                if (look.isError) look.reset();
              }}
              aria-invalid={look.isError || undefined}
              aria-describedby="connect-code-note"
            />
            <Button type="submit" size="xl" variant="outline" disabled={!code.trim()} loading={look.isPending}>
              {t("settings.connect.next")}
            </Button>
          </div>
          <div id="connect-code-note" aria-live="polite">
            {problem && <FieldError>{problem}</FieldError>}
          </div>
        </Field>
      </form>
      <Dialog open={asking !== null && settings !== undefined} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          {asking && settings && (
            <Approval
              key={asking.userCode}
              asking={asking}
              settings={settings}
              onDone={() => {
                setAsking(null);
                setCode("");
              }}
              onClose={() => setAsking(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Approval({ asking, settings, onDone, onClose }: { asking: Asking; settings: Settings; onDone: () => void; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const approve = useMutation({
    meta: { silent: true },
    // The variables hold the password: not kept once the dialog is closed.
    gcTime: 0,
    mutationFn: ({ password, ...key }: Granted) => api.post("/auth/device/approve", { userCode: asking.userCode, key, ...(password && { password }) }),
    onSuccess: (_, { name }) => {
      toast.success(t("settings.connect.done", { name }));
      const read = () => void qc.invalidateQueries({ queryKey: qk.apiKeys });
      read();
      setTimeout(read, COLLECTED_MS);
      onDone();
    },
  });
  const unknown = approve.error instanceof ApiError && approve.error.code === "unknown_code";

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("settings.connect.title", { name: asking.name })}</DialogTitle>
        <DialogDescription>
          {t("settings.connect.compare", { ip: asking.ip, when: timeAgo(asking.startedAt) })}
          <span className="mt-2 block font-mono text-lg tracking-widest text-foreground">{asking.userCode.toUpperCase()}</span>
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
