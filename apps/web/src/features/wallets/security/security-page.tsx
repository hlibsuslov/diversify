import { type ComponentType, type ReactNode, useState } from "react";
import {
  ArchiveRestoreIcon,
  DownloadIcon,
  EyeIcon,
  FileLockIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  RectangleEllipsisIcon,
  ScrollTextIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/common/hint";
import { ErrorState } from "@/components/common/states";
import { PAGE } from "@/components/layout/frame";
import { PageHeader } from "@/components/layout/sub-nav";
import { SettingsGroup, SettingsSection } from "@/features/settings/settings-section";
import { HelpLink } from "@/features/help/help-link";
import { useSettings } from "@/hooks/use-settings";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { DownloadBackupDialog, RestoreBackupDialog } from "./backup-dialogs";
import { usePasskeys } from "./passkeys";
import { PasskeysGroup } from "./passkeys-section";
import { ChangePasswordDialog } from "./password-dialog";
import { SecurityRow } from "./security-row";
import { SeedFlowDialog, type SeedFlowMode } from "./seed-flow-dialog";
import { VaultStateBadge } from "./vault-state";

/**
 * Everything about protecting keys, grouped by what the owner is doing: access right now (the lock), getting wallets back
 * (phrase, backup file, restore), and the ways to unlock (password, passkeys). States come from /vault and /vault/passkeys
 * only; nothing secret is fetched to draw this page.
 */
/** Wallets › Security: its own title and the way back to Wallets. */
function WalletsFrame({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <div className={PAGE.form}>
      <PageHeader title={t("wallets.security.title")} description={t("wallets.security.intro")} back={{ to: "/wallets", label: t("nav.wallets") }} />
      {children}
    </div>
  );
}

/** `Frame` is what goes around the cards: Wallets › Security by default, the settings page for Settings › Security. */
export default function SecurityPage({ Frame = WalletsFrame }: { Frame?: ComponentType<{ children: ReactNode }> }) {
  const t = useT();
  const vault = useVault();
  const [seedFlow, setSeedFlow] = useState<SeedFlowMode | null>(null);
  const [dialog, setDialog] = useState<"password" | "download" | "restore" | null>(null);
  const v = vault.data;

  return (
    <Frame>
      {vault.isPending ? (
        <Skeleton className="h-96 w-full rounded-2xl" role="status" aria-label={t("wallets.security.loading")} />
      ) : vault.isError || !v ? (
        <ErrorState error={vault.error} onRetry={() => void vault.refetch()} />
      ) : (
        <div className="flex w-full min-w-0 flex-col gap-6">
          <SettingsSection id="vault-access" title={t("wallets.security.accessTitle")}>
            <SettingsGroup list>
              <VaultRow unlocked={v.unlocked} autoUnlock={v.autoUnlock} />
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="recovery" title={t("wallets.security.recoveryTitle")} action={<HelpLink topic="backup" label="help.learnMore" />}>
            <SettingsGroup list>
              <SecurityRow
                icon={ScrollTextIcon}
                title={<Hint term="recoveryPhrase">{t("wallets.security.phraseTitle")}</Hint>}
                status={
                  !v.hasSeed ? (
                    <Badge variant="neutral">{t("wallets.security.notSetUp")}</Badge>
                  ) : v.seedBackedUp ? (
                    <Badge variant="success">{t("wallets.security.backedUp")}</Badge>
                  ) : (
                    <Badge variant="warning">{t("wallets.security.notBackedUp")}</Badge>
                  )
                }
                help={
                  v.hasSeed ? (
                    <>
                      <span>{v.seedBackedUp ? t.plural("wallets.security.derivedWallets", v.derivedWallets) : t("wallets.security.notBackedUpMeans")}</span>
                      {v.importedWallets > 0 && <span>{t.plural("wallets.security.importedKeys", v.importedWallets)}</span>}
                    </>
                  ) : (
                    t("wallets.security.phraseIntro")
                  )
                }
              >
                {!v.hasSeed ? (
                  <>
                    <Button onClick={() => setSeedFlow("create")}>
                      <KeyRoundIcon data-icon="inline-start" />
                      {t("wallets.security.create")}
                    </Button>
                    <Button variant="outline" onClick={() => setSeedFlow("import")}>
                      {t("wallets.security.import")}
                    </Button>
                  </>
                ) : !v.seedBackedUp ? (
                  <Button onClick={() => setSeedFlow("backup")}>{t("auth.setup.backUpNow")}</Button>
                ) : (
                  <Button variant="outline" onClick={() => setSeedFlow("reveal")}>
                    <EyeIcon data-icon="inline-start" />
                    {t("wallets.security.showPhrase")}
                  </Button>
                )}
              </SecurityRow>
              <SecurityRow icon={FileLockIcon} title={t("wallets.security.backupTitle")} help={t("wallets.security.backupDesc")}>
                <Button variant="outline" onClick={() => setDialog("download")}>
                  <DownloadIcon data-icon="inline-start" />
                  {t("wallets.security.download")}
                </Button>
              </SecurityRow>
              <SecurityRow icon={ArchiveRestoreIcon} title={t("wallets.security.restoreTitle")} help={t("wallets.security.restoreRowDesc")}>
                <Button variant="outline" onClick={() => setDialog("restore")}>
                  <UploadIcon data-icon="inline-start" />
                  {t("wallets.security.restore")}
                </Button>
              </SecurityRow>
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="unlock" title={t("wallets.security.unlockTitle")}>
            <PasswordGroup onChange={() => setDialog("password")} />
            <PasskeysGroup unlocked={v.unlocked} />
          </SettingsSection>
        </div>
      )}
      <SeedFlowDialog mode={seedFlow} onClose={() => setSeedFlow(null)} />
      <ChangePasswordDialog open={dialog === "password"} onOpenChange={(o) => !o && setDialog(null)} />
      <DownloadBackupDialog open={dialog === "download"} onOpenChange={(o) => !o && setDialog(null)} />
      <RestoreBackupDialog open={dialog === "restore"} onOpenChange={(o) => !o && setDialog(null)} />
    </Frame>
  );
}

/**
 * The lock: its current mode and what locking does to trading, said before the press and from the trading mode the
 * server reports. The badge moves only when the server confirms the lock.
 */
function VaultRow({ unlocked, autoUnlock }: { unlocked: boolean; autoUnlock: boolean }) {
  const t = useT();
  const lock = useVaultLock();
  const mode = useSettings().data?.tradingMode;
  const effect = mode === "live" ? t("wallets.security.lockLive") : mode === "paper" ? t("wallets.security.lockPaper") : t("wallets.security.lockHint");
  return (
    <SecurityRow
      icon={LockKeyholeIcon}
      title={t("wallets.security.vaultTitle")}
      status={<VaultStateBadge unlocked={unlocked} />}
      help={
        <>
          <span>{effect}</span>
          {autoUnlock && <span>{t("wallets.security.autoUnlock")}</span>}
        </>
      }
    >
      {unlocked && !autoUnlock && (
        <Button variant="outline" loading={lock.isPending} onClick={() => lock.mutate(undefined, { onSuccess: () => toast.success(t("account.vaultLocked")) })}>
          <LockKeyholeIcon data-icon="inline-start" />
          {t("wallets.security.lock")}
        </Button>
      )}
    </SecurityRow>
  );
}

/** The master password, with the one consequence of changing it that is easy to miss: every passkey is removed. */
function PasswordGroup({ onChange }: { onChange: () => void }) {
  const t = useT();
  const count = usePasskeys().data?.length ?? 0;
  return (
    <SettingsGroup list>
      <SecurityRow
        icon={RectangleEllipsisIcon}
        title={t("wallets.security.passwordTitle")}
        help={
          <>
            <span>{t("wallets.security.passwordDesc")}</span>
            {count > 0 && (
              <span className="flex items-start gap-1.5 text-foreground">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                {t.plural("wallets.security.passwordRemovesPasskeys", count)}
              </span>
            )}
          </>
        }
      >
        <Button variant="outline" onClick={onChange}>
          {t("wallets.security.change")}
        </Button>
      </SecurityRow>
    </SettingsGroup>
  );
}
