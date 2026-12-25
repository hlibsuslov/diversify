import { HelpLink } from "@/features/help/help-link";
import { useT } from "@/lib/i18n";
import { ApiKeysCard } from "./api-keys-card";
import { ConnectByCode } from "./connect-approval";
import { HostedApps } from "./hosted-apps";
import { KeyLimits } from "./key-limits";
import { McpSnippet } from "./mcp-snippet";
import { SettingsPage, SettingsSection } from "./settings-section";

/** Agents & API keys: the keys there are and what all of them together may spend, then the ways to let an AI client in. */
export default function IntegrationsSection() {
  const t = useT();
  return (
    <SettingsPage page="integrations">
      <ApiKeysCard />
      <KeyLimits />
      <SettingsSection id="connect" icon="/services/claude.png" title={t("settings.mcpTitle")} action={<HelpLink topic="ai-agents" label="help.learnMore" />}>
        <McpSnippet>
          <ConnectByCode />
        </McpSnippet>
      </SettingsSection>
      <HostedApps />
    </SettingsPage>
  );
}
