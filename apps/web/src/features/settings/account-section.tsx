import { Link } from "react-router";
import {
  KeyRoundIcon,
  LockKeyholeIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  ShieldCheckIcon,
  SunIcon,
  UserRoundIcon,
  WalletIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { CopyButton } from "@/components/common/copy-button";
import { ACCOUNT_STATE_LABEL, accountState, KIND_LABEL, STREAM_DOT, STREAM_LABEL } from "@/components/layout/account-status";
import { SignInWalletsPanel } from "@/features/auth/sign-in-wallets-panel";
import { useStreamStatus } from "@/hooks/use-live-stream";
import { useLogout, useSession } from "@/hooks/use-session";
import { useSettings } from "@/hooks/use-settings";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { SettingsGroup, SettingsPage, SettingsPanel, SettingsRow, SettingsSection } from "./settings-section";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

/** The signed-in account: who it is, who else may sign in, the way to the vault, appearance and language, sign out. */
export default function AccountSection() {
  const t = useT();
  const { data: session } = useSession();
  const canLink = session?.authMode === "wallet" && (session.kind === "evm" || session.kind === "solana");
  return (
    <SettingsPage title={t("settings.nav.account")} description={t("settings.pages.account")}>
      <IdentitySection />
      <SettingsSection title={t("account.signInWallets")} description={t("settings.account.walletsDesc")} icon={WalletIcon}>
        {canLink ? (
          <SettingsPanel>
            <SignInWalletsPanel />
          </SettingsPanel>
        ) : (
          <SettingsGroup>
            <SettingsRow label={t("settings.account.noWalletSignIn")} />
          </SettingsGroup>
        )}
      </SettingsSection>
      <VaultSection />
      <AppearanceSection />
      {session?.authMode === "wallet" && <SessionSection />}
    </SettingsPage>
  );
}

function IdentitySection() {
  const t = useT();
  const { data: session } = useSession();
  const settings = useSettings();
  const stream = useStreamStatus();
  const address = session?.address ?? null;
  const kind = t(session?.kind ? KIND_LABEL[session.kind] : "account.signedIn");
  // The mode on its own; a stop is shown beside it, not in its place.
  const mode = accountState(settings.data && { ...settings.data, killSwitch: false });
  const stopped = settings.data?.killSwitch === true;
  const live = mode === "live";
  return (
    <SettingsSection title={t("settings.account.identityTitle")} description={t("settings.account.identityDesc")} icon={UserRoundIcon}>
      <SettingsGroup>
        <SettingsRow
          label={kind}
          help={
            address ? (
              <span className="font-mono break-all text-foreground" translate="no">
                {address}
              </span>
            ) : undefined
          }
          inline
        >
          {address && <CopyButton value={address} label={t("account.copyAddress")} className="size-9" />}
        </SettingsRow>
        <SettingsRow
          label={
            <>
              {t("settings.account.tradingMode")}
              <StatusBadge state={mode} />
              {stopped && <StatusBadge state="stopped" />}
            </>
          }
          help={settings.data ? (live ? t("modeIndicator.realFunds") : t("modeIndicator.simulation")) : undefined}
        >
          <Button asChild variant="outline">
            <Link to="/settings">{t("settings.account.change")}</Link>
          </Button>
        </SettingsRow>
        <SettingsRow
          label={
            <>
              {t("settings.account.sync")}
              <span className="inline-flex items-center gap-1.5 text-sm font-normal text-muted-foreground">
                <span aria-hidden="true" className={cn("size-1.5 rounded-full", STREAM_DOT[stream])} />
                {t(STREAM_LABEL[stream])}
              </span>
            </>
          }
          help={t("settings.account.syncHelp")}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

/** Trading state in words, never by colour alone; unknown until settings load. */
function StatusBadge({ state }: { state: ReturnType<typeof accountState> }) {
  const t = useT();
  const variant = state === "stopped" ? "danger" : state === "live" ? "warning" : "neutral";
  return <Badge variant={variant}>{t(ACCOUNT_STATE_LABEL[state])}</Badge>;
}

/** Only the lock and the way to Security: the phrase, password, backup and passkeys stay on their own page. */
function VaultSection() {
  const t = useT();
  const vault = useVault();
  const lock = useVaultLock();
  const v = vault.data;
  const canLock = Boolean(v?.unlocked) && !v?.autoUnlock;
  return (
    <SettingsSection title={t("settings.account.vaultTitle")} description={t("settings.account.vaultDesc")} icon={ShieldCheckIcon}>
      <SettingsGroup>
        <SettingsRow
          label={
            <>
              {t("wallets.security.vaultTitle")}
              {v && <Badge variant={v.unlocked ? "success" : "neutral"}>{v.unlocked ? t("wallets.security.unlocked") : t("wallets.security.locked")}</Badge>}
            </>
          }
          help={v?.autoUnlock ? t("wallets.security.autoUnlock") : t("wallets.security.lockHint")}
        >
          {canLock && (
            <Button
              variant="outline"
              loading={lock.isPending}
              onClick={() => lock.mutate(undefined, { onSuccess: () => toast.success(t("account.vaultLocked")) })}
            >
              <LockKeyholeIcon data-icon="inline-start" />
              {t("account.lockVault")}
            </Button>
          )}
        </SettingsRow>
        <SettingsRow label={t("wallets.security.title")} help={t("settings.account.securityHelp")}>
          <Button asChild variant="outline">
            <Link to="/wallets/security">
              <KeyRoundIcon data-icon="inline-start" />
              {t("settings.account.openSecurity")}
            </Link>
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

function AppearanceSection() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  return (
    <SettingsSection title={t("settings.account.appearanceTitle")} description={t("settings.account.appearanceDesc")} icon={PaletteIcon}>
      <SettingsGroup>
        <SettingsRow label={t("theme.title")} help={t("settings.account.themeHelp")}>
          <SegmentedControl
            role="radiogroup"
            aria-label={t("theme.title")}
            value={theme}
            onValueChange={(v) => setTheme(v as Theme)}
            className="w-full sm:w-auto"
          >
            {THEMES.map(([value, Icon]) => (
              <SegmentedControlItem key={value} value={value}>
                <Icon aria-hidden="true" />
                {t(`theme.${value}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t("language.title")} help={t("settings.account.languageHelp")}>
          <SegmentedControl
            role="radiogroup"
            aria-label={t("language.title")}
            value={locale}
            onValueChange={(v) => setLocale(v as Locale)}
            className="w-full sm:w-auto"
          >
            {LOCALES.map((l) => (
              <SegmentedControlItem key={l} value={l} lang={l}>
                {LOCALE_NAME[l]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

function SessionSection() {
  const t = useT();
  const logout = useLogout();
  return (
    <SettingsSection title={t("settings.account.sessionTitle")} icon={LogOutIcon}>
      <SettingsGroup>
        <SettingsRow label={t("account.signOut")} help={t("settings.account.signOutHelp")}>
          <Button variant="outline" loading={logout.isPending} onClick={() => logout.mutate()}>
            <LogOutIcon data-icon="inline-start" />
            {t("account.signOut")}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
