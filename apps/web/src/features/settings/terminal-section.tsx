import { useEffect, useRef, useState } from "react";
import { type ConnectInfo, httpsAddress, terminalLines } from "@diversify/shared";
import { useQueryClient } from "@tanstack/react-query";
import { SquareTerminalIcon } from "lucide-react";
import { ErrorState } from "@/components/common/states";
import { CodeDisplay } from "@/components/ui/code-input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { SESSIONS_KEY } from "@/hooks/use-session";
import { api } from "@/lib/api";
import { DEVICE_CODE, typedCode } from "@/lib/code-entry";
import { useT } from "@/lib/i18n";
import { chooseVia, guideRoute, type Via } from "./connect-model";
import { PasteBlock } from "./connect-parts";
import { DeviceCodeForm, useDeviceCode } from "./device-code";
import { RouteFields, useConnectInfo } from "./route-fields";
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
  const info = useConnectInfo();

  // A linked code never goes by itself: the owner compares it with the terminal and presses the button.
  useEffect(() => {
    if (!linked || !info.data) return;
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
    section.current?.scrollIntoView({ block: "center" });
    // After the page has moved the focus to its heading.
    const frame = requestAnimationFrame(() => section.current?.querySelector<HTMLElement>("button[type=submit]")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [linked, info.data]);

  const letIn = async (password?: string) => {
    await api.post("/auth/device/approve", { userCode: asking!.userCode, ...(password && { password }) });
    device.finish(asking!.name);
    void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
  };

  return (
    <SettingsSection id="terminal" title={t("settings.terminal.title")} description={t("settings.terminal.desc")} icon={SquareTerminalIcon}>
      <SettingsPanel>
        <div ref={section} className="flex flex-col gap-4">
          {info.isPending ? (
            <Skeleton className="h-20 w-full rounded-xl" role="status" aria-label={t("common.loading")} />
          ) : info.isError ? (
            <ErrorState error={info.error} onRetry={() => void info.refetch()} />
          ) : (
            <TerminalSteps info={info.data}>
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
            </TerminalSteps>
          )}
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

/** The line that asks, written for where the terminal is, then (`children`) where its code goes. */
function TerminalSteps({ info, children }: { info: ConnectInfo; children: React.ReactNode }) {
  const t = useT();
  const [here, setHere] = useState(false);
  const [chosen, setChosen] = useState<Via | null>(null);
  const [ssh, setSsh] = useState("");
  const origin = window.location.origin;
  const address = httpsAddress(origin, info);
  const via = chooseVia(chosen, address, info);
  const route = guideRoute(here ? "here" : "computer", via, ssh, origin, info);
  const lines = route && terminalLines(route, info);

  return (
    <>
      <SegmentedControl
        aria-label={t("settings.terminal.where")}
        value={here ? "server" : "computer"}
        onValueChange={(v) => setHere(v === "server")}
        width="full"
        className="sm:w-fit"
      >
        <SegmentedControlItem value="computer">{t("settings.guide.place.computer")}</SegmentedControlItem>
        <SegmentedControlItem value="server">{t("settings.guide.place.server")}</SegmentedControlItem>
      </SegmentedControl>
      {!here && <RouteFields id="terminal" via={via} onVia={setChosen} address={address} ssh={ssh} onSsh={setSsh} />}
      <ol className="flex flex-col gap-5">
        <Step n={1} title={t("settings.terminal.step1")}>
          {lines ? (
            <>
              {lines.install && <PasteBlock line={lines.install} label={t("settings.guide.installLabel")} />}
              <PasteBlock line={lines.login} label={t("settings.terminal.step1")} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("settings.guide.needSsh")}</p>
          )}
        </Step>
        <Step n={2} title={t("settings.terminal.step2")}>
          {children}
        </Step>
      </ol>
    </>
  );
}
