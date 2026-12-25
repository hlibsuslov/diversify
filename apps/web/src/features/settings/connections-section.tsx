import { Link, useLocation } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { ConnectionsPanel } from "./connections-panel";
import { SettingsPage } from "./settings-section";

/** Your own RPC endpoints and service keys, entered here instead of in the environment. */
export default function ConnectionsSection() {
  const t = useT();
  const { state } = useLocation();
  // Sent here from a venue without its key: a way back to it.
  const back = typeof (state as { back?: unknown } | null)?.back === "string" ? (state as { back: string }).back : null;

  return (
    <SettingsPage page="connections">
      {back?.startsWith("/settings/buying") && (
        <Button asChild variant="outline" size="lg" className="self-start">
          <Link to={back}>
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            {t("settings.connections.backToBuying")}
          </Link>
        </Button>
      )}
      <ConnectionsPanel />
    </SettingsPage>
  );
}
