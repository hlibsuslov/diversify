import { useState } from "react";
import type { AuthSession } from "@diversify/shared";
import { LogOutIcon, MonitorIcon, MoonIcon, PaletteIcon, SmartphoneIcon, SunIcon, UserRoundIcon, WalletIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { CopyButton } from "@/components/common/copy-button";
import { ErrorState } from "@/components/common/states";
import { KIND_LABEL, STREAM_LABEL } from "@/components/layout/account-status";
import { browserName } from "@/features/auth/browser-name";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { SignInWalletsPanel } from "@/features/auth/sign-in-wallets-panel";
import { useStreamStatus } from "@/hooks/use-live-stream";
import { useEndSessions, useLogout, useSession, useSessions } from "@/hooks/use-session";
import { formatDateTime, shortMiddle, timeAgo } from "@/lib/format";
import { LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { MASCOT_PACES, type MascotPace, setMascotPace, useMascotPace } from "@/lib/mascot-pace";
import { useTheme, type Theme } from "@/lib/theme";
import { TerminalSection } from "./terminal-section";
import { SettingsGroup, SettingsPage, SettingsPanel, SettingsRow, SettingsSection } from "./settings-section";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

/** The signed-in account: who it is, who else may sign in, appearance and language, the signed-in browsers. */
export default function AccountSection() {
  const t = useT();
  const { data: session } = useSession();
  const canLink = session?.authMode === "wallet" && (session.kind === "evm" || session.kind === "solana");
  return (
    <SettingsPage page="account">
      <IdentitySection />
      <SettingsSection id="sign-in-wallets" title={t("account.signInWallets")} description={t("settings.account.walletsDesc")} icon={WalletIcon}>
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
      <AppearanceSection />
      {session?.authMode === "wallet" && <TerminalSection />}
      {session?.authMode === "wallet" && <SessionSection />}
    </SettingsPage>
  );
}

function IdentitySection() {
  const t = useT();
  const { data: session } = useSession();
  const stream = useStreamStatus();
  const address = session?.address ?? null;
  const kind = t(session?.kind ? KIND_LABEL[session.kind] : "account.signedIn");
  return (
    <SettingsSection id="identity" title={t("settings.account.identityTitle")} icon={UserRoundIcon}>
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
              {t("settings.account.sync")}
              <span className="text-sm font-normal text-muted-foreground">{t(STREAM_LABEL[stream])}</span>
            </>
          }
          help={t("settings.account.syncHelp")}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

function AppearanceSection() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  const pace = useMascotPace();
  return (
    <SettingsSection id="appearance" title={t("settings.account.appearanceTitle")} description={t("settings.account.appearanceDesc")} icon={PaletteIcon}>
      <SettingsGroup>
        <SettingsRow label={t("theme.title")} help={t("settings.account.themeHelp")}>
          <SegmentedControl aria-label={t("theme.title")} value={theme} onValueChange={(v) => setTheme(v as Theme)} width="full" className="sm:w-fit">
            {THEMES.map(([value, Icon]) => (
              <SegmentedControlItem key={value} value={value}>
                <Icon aria-hidden="true" />
                {t(`theme.${value}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t("language.title")} help={t("settings.account.languageHelp")}>
          <SegmentedControl aria-label={t("language.title")} value={locale} onValueChange={(v) => setLocale(v as Locale)} width="full" className="sm:w-fit">
            {LOCALES.map((l) => (
              <SegmentedControlItem key={l} value={l} lang={l}>
                {LOCALE_NAME[l]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t("mascot.title")} help={t("settings.account.mascotHelp")}>
          <SegmentedControl aria-label={t("mascot.title")} value={pace} onValueChange={(v) => setMascotPace(v as MascotPace)} width="full" className="sm:w-fit">
            {MASCOT_PACES.map((p) => (
              <SegmentedControlItem key={p} value={p}>
                {t(`mascot.${p}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

/** The browsers signed in here, this one first: signing out of this one, of another, or of all the others. */
function SessionSection() {
  const t = useT();
  const { data: session } = useSession();
  const sessions = useSessions();
  const logout = useLogout();
  const end = useEndSessions();
  // Its refusal is shown in the dialog.
  const endConfirmed = useEndSessions({ silent: true });
  const [confirming, setConfirming] = useState<string | null>(null);
  const others = sessions.data?.filter((s) => !s.current) ?? [];
  const mine = sessions.data?.find((s) => s.current);
  const pending = end.isPending ? end.variables.id : null;
  /** One that signed in after this browser takes the password, so a stolen session cannot sign the owner out. */
  const signOut = (id: string, which: AuthSession[]) => (which.some((s) => !mine || s.createdAt >= mine.createdAt) ? setConfirming(id) : end.mutate({ id }));
  return (
    <SettingsSection
      id="sessions"
      title={t("settings.account.sessionTitle")}
      description={t("settings.account.sessionDesc")}
      icon={LogOutIcon}
      action={
        others.length > 1 && (
          <Button variant="outline" loading={pending === "others"} onClick={() => signOut("others", others)}>
            {t("settings.account.signOutOthers")}
          </Button>
        )
      }
    >
      {sessions.isPending ? (
        <Skeleton className="h-20 w-full rounded-2xl" role="status" aria-label={t("common.loading")} />
      ) : sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : (
        <SettingsGroup list>
          {sessions.data.map((s) => {
            const { browser, system, phone } = browserName(s.userAgent);
            const name = browser && system ? t("settings.account.browserOn", { browser, system }) : (browser ?? system ?? t("settings.account.unknownBrowser"));
            const Icon = phone ? SmartphoneIcon : MonitorIcon;
            return (
              <SettingsRow
                key={s.id}
                as="li"
                inline
                label={
                  <>
                    <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    {name}
                    {s.current && <Badge variant="success">{t("settings.account.thisBrowser")}</Badge>}
                  </>
                }
                help={
                  <>
                    {s.current
                      ? t("settings.account.sessionUntil", { time: formatDateTime(s.expiresAt) })
                      : t("settings.account.sessionSeen", { time: timeAgo(s.lastSeenAt) })}
                    {s.address !== session?.address && (
                      <>
                        {" · "}
                        <span className="font-mono">{shortMiddle(s.address, 6, 4)}</span>
                      </>
                    )}
                  </>
                }
              >
                <Button
                  variant="outline"
                  size="xl"
                  loading={s.current ? logout.isPending : pending === s.id}
                  disabled={end.isPending}
                  aria-label={s.current ? undefined : t("settings.account.signOutOf", { name })}
                  onClick={() => (s.current ? logout.mutate() : signOut(s.id, [s]))}
                >
                  {t("account.signOut")}
                </Button>
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      )}
      <MasterPasswordDialog
        open={confirming !== null}
        title={t(confirming === "others" ? "settings.account.signOutOthers" : "account.signOut")}
        description={t("settings.account.newerSession")}
        action={t("account.signOut")}
        onConfirm={async (password) => confirming && endConfirmed.mutateAsync({ id: confirming, password })}
        onClose={() => setConfirming(null)}
      />
    </SettingsSection>
  );
}
