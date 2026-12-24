import { useEffect } from "react";
import { useLocation } from "react-router";
import { useApiKeys } from "@/hooks/use-api-keys";
import { useTelegram } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { ApiKeysCard } from "./api-keys-card";
import { ConnectByCode } from "./connect-approval";
import { AgentsIntegration, TelegramIntegration } from "./integrations-cards";
import { HelpLink } from "@/features/help/help-link";
import { HostedApps } from "./hosted-apps";
import { McpSnippet } from "./mcp-snippet";
import { SettingsPage, SettingsSection } from "./settings-section";

/** What is connected, how to connect an AI client, and the keys that let it in. */
export default function IntegrationsSection() {
  const t = useT();
  const { hash } = useLocation();
  const tg = useTelegram();
  const keys = useApiKeys();
  const ready = tg.isSuccess && keys.isSuccess;

  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  return (
    <SettingsPage title={t("settings.nav.integrations")} description={t("settings.pages.integrations")}>
      <div className="grid gap-4 lg:grid-cols-2">
        <TelegramIntegration />
        <AgentsIntegration />
      </div>
      <SettingsSection id="connect" icon="/services/claude.png" title={t("settings.mcpTitle")} action={<HelpLink topic="ai-agents" label="help.learnMore" />}>
        <McpSnippet>
          <ConnectByCode />
        </McpSnippet>
      </SettingsSection>
      <HostedApps />
      <ApiKeysCard />
    </SettingsPage>
  );
}
