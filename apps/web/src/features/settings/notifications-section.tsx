import { useEffect } from "react";
import { Link, useLocation } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTelegram } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { SettingsPage } from "./settings-section";
import { TelegramCard } from "./telegram-card";

export default function NotificationsSection() {
  const t = useT();
  const { hash, state } = useLocation();
  const ready = useTelegram().isSuccess;
  // Sent here from the Integrations page: a way back to the card the owner came from.
  const back = typeof (state as { back?: unknown } | null)?.back === "string" ? (state as { back: string }).back : null;

  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  return (
    <SettingsPage title={t("settings.nav.notifications")} description={t("settings.pages.notifications")}>
      {back?.startsWith("/settings/integrations") && (
        <Button asChild variant="outline" size="lg" className="self-start">
          <Link to={back}>
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            {t("settings.integrations.backToIntegrations")}
          </Link>
        </Button>
      )}
      <TelegramCard />
    </SettingsPage>
  );
}
