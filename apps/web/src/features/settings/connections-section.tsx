import { useEffect } from "react";
import { Link, useLocation } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useProviders } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { ConnectionsPanel } from "./connections-panel";
import { SettingsPage } from "./settings-section";

/** Your own RPC endpoints and service keys, entered here instead of in the environment. */
export default function ConnectionsSection() {
  const t = useT();
  const { hash, state } = useLocation();
  const ready = useProviders().isSuccess;
  // Sent here from another settings page (a venue without its key, a chain's nodes in Data sources): a way back.
  const back = typeof (state as { back?: unknown } | null)?.back === "string" ? (state as { back: string }).back : null;

  useEffect(() => {
    if (ready && hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  return (
    <SettingsPage title={t("settings.connections.nav")} description={t("settings.connections.description")}>
      {back?.startsWith("/settings") && (
        <Button asChild variant="outline" size="lg" className="self-start">
          <Link to={back}>
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            {t(back.startsWith("/settings/sources") ? "settings.connections.backToSources" : "settings.connections.backToTrading")}
          </Link>
        </Button>
      )}
      <ConnectionsPanel layout="page" />
    </SettingsPage>
  );
}
