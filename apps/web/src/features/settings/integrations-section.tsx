import { ApiKeysCard } from "./api-keys-card";
import { ConnectGuide } from "./connect-guide";
import { KeyLimits } from "./key-limits";
import { SettingsPage } from "./settings-section";

/** Agents & API keys: the keys there are and what all of them together may spend, then the guide that lets an AI in. */
export default function IntegrationsSection() {
  return (
    <SettingsPage page="integrations">
      <ApiKeysCard />
      <KeyLimits />
      <ConnectGuide />
    </SettingsPage>
  );
}
