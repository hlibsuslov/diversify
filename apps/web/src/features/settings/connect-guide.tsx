import { useEffect, useState } from "react";
import { MCP_CLIENT_NAMES, MCP_CLIENTS, type McpClientId } from "@diversify/shared";
import {
  CodeXmlIcon,
  MousePointer2Icon,
  SparklesIcon,
  GlobeIcon,
  KeyRoundIcon,
  LaptopIcon,
  PlugIcon,
  ServerIcon,
  ShieldAlertIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { ErrorState } from "@/components/common/states";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/help-link";
import { useT } from "@/lib/i18n";
import { AppGuide } from "./connect-app";
import { ApprovalDialog, useConnectLink } from "./connect-approval";
import { ComputerGuide } from "./connect-computer";
import { afterApproval, APPS, type GuideState, PLACES, readGuide, writeGuide } from "./connect-model";
import { Choices } from "./connect-parts";
import { useDeviceCode } from "./device-code";
import { useConnectInfo } from "./route-fields";
import { SettingsPanel, SettingsSection } from "./settings-section";

const PLACE_ICONS = { computer: LaptopIcon, app: GlobeIcon, server: ServerIcon } as const;
const CLIENT_ICONS: Record<McpClientId, string | typeof CodeXmlIcon> = {
  "claude-code": SquareTerminalIcon,
  "claude-desktop": "/services/claude.png",
  cursor: MousePointer2Icon,
  vscode: CodeXmlIcon,
  codex: "/services/chatgpt.png",
  gemini: SparklesIcon,
};
const APP_ICONS = { chatgpt: "/services/chatgpt.png", claude: "/services/claude.png", other: KeyRoundIcon } as const;

/** What the owner chose, kept in the address so a reload goes on from there. */
function useGuide() {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState(() => readGuide(search));
  // The fields are bound to the state, not to the address: the router's update comes late and would move the caret.
  useEffect(() => {
    const next = writeGuide(search, state);
    if (next !== writeGuide(search, readGuide(search))) void navigate({ search: next, hash }, { replace: true });
  }, [state, search, hash, navigate]);
  return [state, (patch: Partial<GuideState>) => setState((s) => ({ ...s, ...patch }))] as const;
}

/**
 * The one way to connect an AI (ADR 0030): where it runs, then two to four steps with the full text to paste, up to the AI's first
 * call. All lines come from `connect-guide.ts` in the shared package.
 */
export function ConnectGuide() {
  const t = useT();
  const [state, set] = useGuide();
  const info = useConnectInfo();
  const device = useDeviceCode("key");
  useConnectLink(device);
  // Another choice is another key to wait for.
  const choose = (patch: Partial<GuideState>) => {
    device.another();
    set({ ...patch, key: "", since: "" });
  };

  return (
    <SettingsSection id="connect" icon={PlugIcon} title={t("settings.guide.title")} action={<HelpLink topic="ai-agents" label="help.learnMore" />}>
      <SettingsPanel>
        <Choices
          label={t("settings.guide.where")}
          value={state.where}
          onChange={(where) => choose({ where })}
          options={PLACES.map((p) => ({ value: p, label: t(`settings.guide.place.${p}`), icon: PLACE_ICONS[p] }))}
        />
        {state.where === "app" ? (
          <Choices
            label={t("settings.guide.app")}
            value={state.app}
            onChange={(app) => choose({ app })}
            options={APPS.map((a) => ({
              value: a,
              label: a === "other" ? t("settings.guide.otherApp") : a === "chatgpt" ? "ChatGPT" : "Claude",
              icon: APP_ICONS[a],
            }))}
          />
        ) : (
          <Choices
            compact
            label={t("settings.guide.client")}
            value={state.client}
            onChange={(client) => choose({ client })}
            options={MCP_CLIENTS.map((c) => ({ value: c, label: MCP_CLIENT_NAMES[c], icon: CLIENT_ICONS[c] }))}
          />
        )}
      </SettingsPanel>
      {info.isPending ? (
        <Skeleton className="h-32 w-full rounded-xl" role="status" aria-label={t("common.loading")} />
      ) : info.isError ? (
        <ErrorState error={info.error} onRetry={() => void info.refetch()} />
      ) : state.where === "app" ? (
        <AppGuide state={state} set={set} info={info.data} />
      ) : (
        <ComputerGuide state={state} set={set} info={info.data} device={device} />
      )}
      <SettingsPanel>
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("settings.guide.fullAccess")}
        </p>
      </SettingsPanel>
      <ApprovalDialog device={device} onApproved={(key, since, asker) => set({ key, since, ...afterApproval(state, asker) })} />
    </SettingsSection>
  );
}
