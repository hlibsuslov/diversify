import { useT } from "@/lib/i18n";
import { ConnectionsPanel } from "./connections-panel";
import { SettingsPage } from "./settings-section";

/** Your own RPC endpoints and service keys, entered here instead of in the environment. */
export default function ConnectionsSection() {
  const t = useT();
  return (
    <SettingsPage title={t("settings.connections.nav")} description={t("settings.connections.description")}>
      <ConnectionsPanel layout="page" />
    </SettingsPage>
  );
}
