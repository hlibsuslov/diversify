import { useT } from "@/lib/i18n";
import { SettingsPage } from "./settings-section";
import { TelegramCard } from "./telegram-card";

export default function NotificationsSection() {
  const t = useT();
  return (
    <SettingsPage title={t("settings.nav.notifications")} description={t("settings.pages.notifications")}>
      <TelegramCard />
    </SettingsPage>
  );
}
