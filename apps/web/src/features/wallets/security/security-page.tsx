import { useState, type ReactNode } from "react";
import { DownloadIcon, EyeIcon, KeyRoundIcon, LockKeyholeIcon, UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/common/hint";
import { ErrorState } from "@/components/common/states";
import { PageHeader } from "@/components/layout/sub-nav";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { DownloadBackupDialog, RestoreBackupDialog } from "./backup-dialogs";
import { PasskeysSection } from "./passkeys-section";
import { ChangePasswordDialog } from "./password-dialog";
import { SeedFlowDialog, type SeedFlowMode } from "./seed-flow-dialog";

function Row({ title, status, description, children }: { title: ReactNode; status?: ReactNode; description: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-5 sm:px-7">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2 text-base font-medium">
          {title}
          {status}
        </p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </li>
  );
}

/** Everything about protecting keys, in one list: phrase, password, backup, lock. */
export default function SecurityPage() {
  const t = useT();
  const vault = useVault();
  const lock = useVaultLock();
  const [seedFlow, setSeedFlow] = useState<SeedFlowMode | null>(null);
  const [dialog, setDialog] = useState<"password" | "download" | "restore" | null>(null);
  const v = vault.data;

  return (
    <>
      <PageHeader title={t("wallets.security.title")} back={{ to: "/wallets", label: t("nav.wallets") }} />
      {vault.isPending ? (
        <Skeleton className="h-64 w-full rounded-3xl" role="status" aria-label={t("wallets.security.loading")} />
      ) : vault.isError || !v ? (
        <ErrorState error={vault.error} onRetry={() => void vault.refetch()} />
      ) : (
        <ul className="divide-y divide-border/70 overflow-hidden rounded-3xl bg-card ring-1 ring-foreground/10">
          <Row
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
            description={
              v.hasSeed
                ? `${t.plural("wallets.security.derivedWallets", v.derivedWallets)}${v.importedWallets > 0 ? `, ${t.plural("wallets.security.importedKeys", v.importedWallets)}` : ""}.`
                : t("wallets.security.phraseIntro")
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
              <Button variant="outline" onClick={() => setSeedFlow("backup")}>
                <EyeIcon data-icon="inline-start" />
                {t("wallets.security.showPhrase")}
              </Button>
            )}
          </Row>
          <Row title={t("wallets.security.passwordTitle")} description={t("wallets.security.passwordDesc")}>
            <Button variant="outline" onClick={() => setDialog("password")}>
              {t("wallets.security.change")}
            </Button>
          </Row>
          <Row title={t("wallets.security.backupTitle")} description={t("wallets.security.backupDesc")}>
            <Button variant="outline" onClick={() => setDialog("download")}>
              <DownloadIcon data-icon="inline-start" />
              {t("wallets.security.download")}
            </Button>
            <Button variant="outline" onClick={() => setDialog("restore")}>
              <UploadIcon data-icon="inline-start" />
              {t("wallets.security.restore")}
            </Button>
          </Row>
          <Row
            title={t("wallets.security.vaultTitle")}
            status={<Badge variant={v.unlocked ? "success" : "neutral"}>{v.unlocked ? t("wallets.security.unlocked") : t("wallets.security.locked")}</Badge>}
            description={v.autoUnlock ? t("wallets.security.autoUnlock") : t("wallets.security.lockHint")}
          >
            <Button
              variant="outline"
              disabled={lock.isPending || v.autoUnlock || !v.unlocked}
              onClick={() => lock.mutate(undefined, { onSuccess: () => toast.success(t("account.vaultLocked")) })}
            >
              <LockKeyholeIcon data-icon="inline-start" />
              {t("wallets.security.lock")}
            </Button>
          </Row>
        </ul>
      )}
      {v && <PasskeysSection unlocked={v.unlocked} />}
      <SeedFlowDialog mode={seedFlow} onClose={() => setSeedFlow(null)} />
      <ChangePasswordDialog open={dialog === "password"} onOpenChange={(o) => !o && setDialog(null)} />
      <DownloadBackupDialog open={dialog === "download"} onOpenChange={(o) => !o && setDialog(null)} />
      <RestoreBackupDialog open={dialog === "restore"} onOpenChange={(o) => !o && setDialog(null)} />
    </>
  );
}
