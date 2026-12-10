import { SettingsPage, SettingsSection } from "./settings-section";
import { useT } from "@/lib/i18n";
import { AgentsIntegration, TelegramIntegration } from "./integrations-cards";
import { ApiKeysCard } from "./api-keys-card";
import { McpSnippet } from "./mcp-snippet";

/** What is connected, how to connect an AI agent, and the keys that let it in. */
export default function IntegrationsSection() {
  const t = useT();
  return (
    <SettingsPage title={t("settings.nav.integrations")} description={t("settings.pages.integrations")}>
      <div className="grid gap-4 lg:grid-cols-2">
        <TelegramIntegration />
        <AgentsIntegration />
      </div>
      <SettingsSection id="connect" icon="/services/claude.png" title={t("settings.mcpTitle")} description={t("settings.mcpDesc")}>
        <McpSnippet />
      </SettingsSection>
      <ApiKeysCard />
    </SettingsPage>
  );
}
