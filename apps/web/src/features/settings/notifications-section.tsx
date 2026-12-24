import { SettingsPage } from "./settings-section";
import { TelegramCard } from "./telegram-card";

/** Notifications: the Telegram bot and what it reports. */
export default function NotificationsSection() {
  return (
    <SettingsPage page="notifications">
      <TelegramCard />
    </SettingsPage>
  );
}
