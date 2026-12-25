import type { ReactNode } from "react";
import SecurityPage from "@/features/wallets/security/security-page";
import { SettingsPage } from "./settings-section";

const Frame = ({ children }: { children: ReactNode }) => <SettingsPage page="security">{children}</SettingsPage>;

/** Settings › Security: the same vault, recovery and unlock cards as Wallets › Security, inside the settings shell. */
export default function SecuritySection() {
  return <SecurityPage Frame={Frame} />;
}
