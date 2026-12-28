import { type ReactNode, useEffect, useRef, useState } from "react";
import { type ConnectInfo, httpsAddress, terminalLines } from "@diversify/shared";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRoundIcon, LockIcon, type LucideIcon, MonitorIcon, ServerIcon, SquareTerminalIcon, TerminalIcon } from "lucide-react";
import { CopyButton } from "@/components/common/copy-button";
import { ErrorState } from "@/components/common/states";
import { CodeDisplay } from "@/components/ui/code-input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { SESSIONS_KEY } from "@/hooks/use-session";
import { api } from "@/lib/api";
import { DEVICE_CODE, typedCode } from "@/lib/code-entry";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { chooseVia, guideRoute, type Via } from "./connect-model";
import { DeviceCodeForm, useDeviceCode } from "./device-code";
import { DOCS, DocsLink, SshField, useConnectInfo } from "./route-fields";
import { SettingsPanel, SettingsSection } from "./settings-section";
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
                compact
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

/** Where the terminal is, the lines to run there, then (`children`) where its code goes. */
function TerminalSteps({ info, children }: { info: ConnectInfo; children: ReactNode }) {
  const t = useT();
  const [here, setHere] = useState(false);
  const [chosen, setChosen] = useState<Via | null>(null);
  const [ssh, setSsh] = useState("");
  const origin = window.location.origin;
  const address = httpsAddress(origin, info);
  const via = chooseVia(chosen, address, info);
  const route = guideRoute(here ? "here" : "computer", via, ssh, origin, info);
  const lines = route && terminalLines(route, info);
  const commands = lines && [
    ...(lines.install ? [{ text: lines.install.text, label: t("settings.guide.installLabel") }] : []),
    { text: lines.login.text, label: t("settings.terminal.step1") },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedControl
          aria-label={t("settings.terminal.where")}
          value={here ? "server" : "computer"}
          onValueChange={(v) => setHere(v === "server")}
          width="full"
          className="sm:w-fit max-[26rem]:[&_svg]:hidden"
        >
          <SegmentedControlItem value="computer">
            <MonitorIcon aria-hidden="true" />
            {t("settings.guide.place.computer")}
          </SegmentedControlItem>
          <SegmentedControlItem value="server">
            <ServerIcon aria-hidden="true" />
            {t("settings.guide.place.server")}
          </SegmentedControlItem>
        </SegmentedControl>
        {here ? (
          <span className={cn("text-xs text-muted-foreground", APPEAR)}>{t("settings.terminal.local")}</span>
        ) : (
          address !== null && (
            <div className={cn("flex items-center gap-3", APPEAR)}>
              <span className="hidden h-6 w-px bg-border sm:block" aria-hidden="true" />
              <SegmentedControl aria-label={t("settings.guide.via")} value={via} onValueChange={(v) => setChosen(v as Via)}>
                <SegmentedControlItem value="https">
                  <LockIcon aria-hidden="true" />
                  HTTPS
                </SegmentedControlItem>
                <SegmentedControlItem value="ssh">
                  <KeyRoundIcon aria-hidden="true" />
                  SSH
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          )
        )}
      </div>
      {!here && address === null && (
        <p className="text-sm text-muted-foreground">
          {t("settings.guide.noHttps")} <DocsLink href={`${DOCS}CONNECT_AI.md`}>{t("settings.guide.noHttpsHow")}</DocsLink>
        </p>
      )}
      {!here && via === "ssh" && (
        <div className={APPEAR}>
          <SshField id="terminal" ssh={ssh} onSsh={setSsh} />
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Heading icon={TerminalIcon}>{t("settings.terminal.step1")}</Heading>
        {commands ? <Commands key={`${here}-${via}`} commands={commands} /> : <p className="text-sm text-muted-foreground">{t("settings.guide.needSsh")}</p>}
      </div>
      <div className="flex flex-col gap-2 border-t pt-4">
        <Heading icon={KeyRoundIcon}>{t("settings.terminal.step2")}</Heading>
        {children}
      </div>
    </>
  );
}

const APPEAR = "animate-in fade-in duration-200 motion-reduce:animate-none";

function Heading({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <h3 className="flex items-center gap-2 text-sm font-medium">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      {children}
    </h3>
  );
}

/** The lines to run, in order, in one block: each with its own copy button. */
function Commands({ commands }: { commands: { text: string; label: string }[] }) {
  const t = useT();
  return (
    <div className={cn("divide-y rounded-lg bg-muted/60", APPEAR)}>
      {commands.map(({ text, label }) => (
        <div key={label} className="flex min-h-control-form items-center gap-2 pr-1 pl-3 font-mono text-[0.8125rem]">
          <span className="text-muted-foreground select-none" aria-hidden="true">
            $
          </span>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset groups controls, this is one line of text. */}
          <code role="group" aria-label={label} className="min-w-0 flex-1 py-2 wrap-break-word" translate="no">
            {text}
          </code>
          <CopyButton value={text} label={`${t("common.copyCommand")}: ${label}`} className="size-control-regular text-muted-foreground" />
        </div>
      ))}
    </div>
  );
}
