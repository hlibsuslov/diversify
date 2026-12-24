import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { type DeviceLoginRequest, NO_KEY_BOUNDS, type Settings, withBounds } from "@diversify/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlaskConicalIcon, OctagonXIcon } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { VaultUsername } from "@/features/auth/auth-layout";
import { useSettings } from "@/hooks/use-settings";
import { api, ApiError } from "@/lib/api";
import { formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { qk } from "@/lib/query-keys";
import type { ApiKeyScope } from "@/lib/types";
import { BoundsLine, KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsErrors, chosenBounds, sharedAsOwn } from "./key-bounds-model";
import { ScopeField } from "./scope-field";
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
          <FieldLabel htmlFor="connect-code">{t("settings.connect.code")}</FieldLabel>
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
  const [name, setName] = useState(asking.name.slice(0, 64));
  const [scope, setScope] = useState<ApiKeyScope>(asking.scope ?? "read");
  const [draft, setDraft] = useState(() => sharedAsOwn(settings));
  const [errors, setErrors] = useState<BoundsErrors>({});
  const [password, setPassword] = useState("");
  const { change } = chosenBounds(draft, scope);
  const full = scope === "full";

  const approve = useMutation({
    meta: { silent: true },
    // The variables hold the password: not kept once the dialog is closed.
    gcTime: 0,
    mutationFn: (withPassword: string | null) =>
      api.post("/auth/device/approve", {
        userCode: asking.userCode,
        key: { name: name.trim(), scope, bounds: change },
        ...(withPassword && { password: withPassword }),
      }),
    onSuccess: () => {
      toast.success(t("settings.connect.done", { name: name.trim() }));
      const read = () => void qc.invalidateQueries({ queryKey: qk.apiKeys });
      read();
      setTimeout(read, COLLECTED_MS);
      onDone();
    },
  });
  const failed = approve.error instanceof ApiError ? approve.error.code : null;
  const wrongPassword = failed === "wrong_password" ? t("auth.vault.wrongPassword") : failed === "too_many_attempts" ? t("auth.vault.tooManyAttempts") : null;
  const problem = approve.error && !wrongPassword ? (failed === "unknown_code" ? t("settings.connect.unknownCode") : serverText(approve.error.message)) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = chosenBounds(draft, scope).errors;
    setErrors(found);
    if (!name.trim() || (full && !password) || approve.isPending || Object.keys(found).length > 0) return;
    approve.mutate(full ? password : null);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("settings.connect.title", { name: asking.name })}</DialogTitle>
        <DialogDescription>
          {t("settings.connect.compare", { ip: asking.ip, when: timeAgo(asking.startedAt) })}
          <span className="mt-2 block font-mono text-lg tracking-widest text-foreground">{asking.userCode.toUpperCase()}</span>
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex min-w-0 flex-col gap-5" noValidate>
        <ScopeField id="connect-scope" scope={scope} onChange={setScope} />
        <div className="flex flex-col gap-1.5">
          <ExpandableDetails summary={t("settings.connect.limits")} defaultOpen={Object.keys(errors).length > 0}>
            <div className="flex flex-col gap-5">
              <Field>
                <FieldLabel htmlFor="connect-name">{t("settings.keys.name")}</FieldLabel>
                <Input id="connect-name" size="lg" value={name} maxLength={64} autoComplete="off" onChange={(e) => setName(e.target.value)} />
              </Field>
              <KeyBoundsFields id="connect-key" scope={scope} value={draft} errors={errors} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />
              {(scope === "admin" || full) && (
                <p className="text-sm text-muted-foreground">
                  {t("settings.connect.shared", { buy: formatUsd(settings.keyBuys.dailyUsd), send: formatUsd(settings.keySends.dailyUsd) })}
                </p>
              )}
            </div>
          </ExpandableDetails>
          <BoundsLine bounds={withBounds(NO_KEY_BOUNDS, change)} scope={scope} />
        </div>
        <InTheWay settings={settings} trades={scope === "admin" || full} />
        {full && (
          <Field data-invalid={wrongPassword !== null || undefined}>
            <VaultUsername />
            <FieldLabel htmlFor="connect-password">{t("auth.vault.masterPassword")}</FieldLabel>
            <Input
              id="connect-password"
              name="password"
              size="xl"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (approve.isError) approve.reset();
              }}
              aria-invalid={wrongPassword !== null || undefined}
              aria-describedby="connect-password-note"
            />
            <div id="connect-password-note" aria-live="polite">
              {wrongPassword && <FieldError>{wrongPassword}</FieldError>}
            </div>
          </Field>
        )}
        {problem && <FieldError role="alert">{problem}</FieldError>}
        <DialogFooter>
          <Button type="button" variant="outline" size="xl" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="xl" disabled={!name.trim() || (full && !password)} loading={approve.isPending}>
            {t("settings.connect.approve")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** What the agent would run into after the approval, said before it. The vault is open whenever the panel is. */
function InTheWay({ settings, trades }: { settings: Settings; trades: boolean }): ReactNode {
  const t = useT();
  if (!trades) return null;
  if (settings.killSwitch) return <Notice tone="warning" icon={OctagonXIcon} title={t("settings.connect.stopped")} />;
  return settings.tradingMode === "paper" ? <Notice icon={FlaskConicalIcon} title={t("settings.connect.paper")} /> : null;
}
