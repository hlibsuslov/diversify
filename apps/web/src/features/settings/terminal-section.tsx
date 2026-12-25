import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SquareTerminalIcon } from "lucide-react";
import { CommandLine } from "@/components/common/command-line";
import { CodeDisplay } from "@/components/ui/code-input";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { SESSIONS_KEY } from "@/hooks/use-session";
import { api } from "@/lib/api";
import { DEVICE_CODE, typedCode } from "@/lib/code-entry";
import { useT } from "@/lib/i18n";
import { DeviceCodeForm, useDeviceCode } from "./device-code";
import { SettingsPanel, SettingsSection } from "./settings-section";
import { Step } from "./step";
import { codeFromHash } from "./terminal-code";

/** Lets a terminal in as the owner: its code, then who asks, then the master password. */
export function TerminalSection() {
  const t = useT();
  const qc = useQueryClient();
  const section = useRef<HTMLDivElement>(null);
  // Read once: the address bar is cleared right after.
  const [linked] = useState(() => codeFromHash(window.location.hash, "terminal"));
  const device = useDeviceCode("session", linked);
  const { asking } = device;

  // A linked code never goes by itself: the owner compares it with the terminal and presses the button.
  useEffect(() => {
    if (!linked) return;
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
    section.current?.scrollIntoView({ block: "center" });
    // After the page has moved the focus to its heading.
    const frame = requestAnimationFrame(() => section.current?.querySelector<HTMLElement>("button[type=submit]")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [linked]);

  const letIn = async (password?: string) => {
    await api.post("/auth/device/approve", { userCode: asking!.userCode, ...(password && { password }) });
    device.finish(asking!.name);
    void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
  };

  return (
    <SettingsSection id="terminal" title={t("settings.terminal.title")} description={t("settings.terminal.desc")} icon={SquareTerminalIcon}>
      <SettingsPanel>
        <div ref={section}>
          <ol className="flex flex-col gap-5">
            <Step n={1} title={t("settings.terminal.step1")}>
              <CommandLine command="diversify login" />
            </Step>
            <Step n={2} wide title={t("settings.terminal.step2")}>
              <DeviceCodeForm
                id="terminal-code"
                label={t("settings.terminal.code")}
                device={device}
                texts={{
                  after: t("settings.terminal.after"),
                  next: t("settings.terminal.next"),
                  unknownCode: t("settings.terminal.unknownCode"),
                  done: (name) => t("settings.terminal.done", { name }),
                }}
              />
            </Step>
          </ol>
        </div>
      </SettingsPanel>
      <MasterPasswordDialog
        open={asking !== null}
        title={t("settings.terminal.confirmTitle")}
        description={
          asking && (
            <>
              {t("settings.terminal.confirm", { name: asking.name, ip: asking.ip })}
              <CodeDisplay code={typedCode(asking.userCode, DEVICE_CODE)} format={DEVICE_CODE} className="mt-3 w-[calc(100%+2.5rem)]" />
            </>
          )
        }
        action={t("settings.terminal.letIn")}
        onConfirm={letIn}
        onClose={device.close}
      />
    </SettingsSection>
  );
}
