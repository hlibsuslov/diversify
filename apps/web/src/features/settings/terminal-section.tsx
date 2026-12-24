import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DeviceLoginRequest } from "@diversify/shared";
import { SquareTerminalIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useVault } from "@/hooks/use-vault";
import { SESSIONS_KEY } from "@/hooks/use-session";
import { api, ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { SettingsPanel, SettingsSection } from "./settings-section";
import { codeFromHash, pageFor } from "./terminal-code";

/** Lets a terminal in as the owner: its code, then who asks, then the master password. */
export function TerminalSection() {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const vault = useVault();
  const section = useRef<HTMLDivElement>(null);
  const [code, setCode] = useState(() => codeFromHash(window.location.hash, "terminal") ?? "");
  const [asking, setAsking] = useState<(DeviceLoginRequest & { userCode: string }) | null>(null);

  // A filled-in code never confirms itself: the owner compares it with the terminal and presses the button.
  useEffect(() => {
    if (!codeFromHash(window.location.hash, "terminal")) return;
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
    section.current?.scrollIntoView({ block: "center" });
    section.current?.querySelector("button")?.focus({ preventScroll: true });
  }, []);

  const look = useMutation({
    meta: { silent: true },
    mutationFn: (userCode: string) => api.post<DeviceLoginRequest>("/auth/device/lookup", { userCode }),
    onSuccess: (found, userCode) => {
      if (found.grant === "key") void navigate(pageFor("key", userCode));
      else setAsking({ ...found, userCode });
    },
  });
  const letIn = async (password?: string) => {
    await api.post("/auth/device/approve", { userCode: asking!.userCode, ...(password && { password }) });
    setCode("");
    toast.success(t("settings.terminal.done"));
    void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
  };
  const problem =
    look.error && (look.error instanceof ApiError && look.error.code === "unknown_code" ? t("settings.terminal.unknownCode") : look.error.message);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.trim() && !look.isPending) look.mutate(code.trim());
  }

  return (
    <SettingsSection id="terminal" title={t("settings.terminal.title")} description={t("settings.terminal.desc")} icon={SquareTerminalIcon}>
      <SettingsPanel>
        <div ref={section}>
          <form onSubmit={submit} noValidate>
            <Field data-invalid={look.isError || undefined}>
              <FieldLabel htmlFor="terminal-code">{t("settings.terminal.code")}</FieldLabel>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="terminal-code"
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
                  aria-describedby="terminal-code-note"
                />
                <Button type="submit" size="xl" disabled={!code.trim() || vault.isPending} loading={look.isPending}>
                  {t("settings.terminal.next")}
                </Button>
              </div>
              <div id="terminal-code-note" aria-live="polite">
                {problem && <FieldError>{problem}</FieldError>}
              </div>
            </Field>
          </form>
        </div>
      </SettingsPanel>
      <MasterPasswordDialog
        open={asking !== null}
        title={t("settings.terminal.confirmTitle")}
        description={asking && t("settings.terminal.confirm", { name: asking.name, ip: asking.ip, code: asking.userCode.toUpperCase() })}
        action={t("settings.terminal.letIn")}
        onConfirm={letIn}
        onClose={() => setAsking(null)}
      />
    </SettingsSection>
  );
}
