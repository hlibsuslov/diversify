import { useState, type FormEvent } from "react";
import { DownloadIcon, InfoIcon, UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useBackupVault, useRestoreVault } from "@/hooks/use-vault";
import { formatDate } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { readBackupFile, type BackupFileCheck, type BackupFileProblem } from "./backup-file";

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DownloadBackupDialog({ open, onOpenChange }: DialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">{open && <DownloadForm onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function DownloadForm({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [password, setPassword] = useState("");
  const backup = useBackupVault();

  function submit(e: FormEvent) {
    e.preventDefault();
    backup.mutate(password, {
      onSuccess: (data) => {
        download(`diversify-vault-backup-${new Date().toISOString().slice(0, 10)}.json`, data);
        toast.success(t("wallets.security.backup.downloaded"), { description: t("wallets.security.backup.downloadedDesc") });
        onClose();
      },
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("wallets.security.backup.downloadTitle")}</DialogTitle>
        <DialogDescription>{t("wallets.security.backup.downloadDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <Field data-invalid={backup.isError || undefined}>
          <FieldLabel htmlFor="backup-password">{t("auth.vault.masterPassword")}</FieldLabel>
          <Input
            id="backup-password"
            size="xl"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={backup.isError}
          />
          {backup.isError && <FieldError>{backup.error.message}</FieldError>}
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!password} loading={backup.isPending}>
            <DownloadIcon data-icon="inline-start" />
            {t("wallets.security.download")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function RestoreBackupDialog({ open, onOpenChange }: DialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">{open && <RestoreForm onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

const FILE_PROBLEM: Record<BackupFileProblem, MessageKey> = {
  json: "wallets.security.backup.invalidJson",
  format: "wallets.security.backup.notBackup",
  version: "wallets.security.backup.newerVersion",
};

/**
 * Restore adds; it never replaces. The file is checked as soon as it is picked (JSON, format, version), and what it holds
 * is shown before the password is sent. Cancel or a refused password leaves this vault exactly as it was.
 */
function RestoreForm({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [file, setFile] = useState<{ name: string; check: BackupFileCheck } | null>(null);
  const [password, setPassword] = useState("");
  const restore = useRestoreVault();
  const ready = file?.check.ok ? file.check : null;

  async function pick(picked: File | undefined) {
    restore.reset();
    if (!picked) return setFile(null);
    setFile({ name: picked.name, check: readBackupFile(await picked.text()) });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !password) return;
    try {
      await restore.mutateAsync({ backup: ready.backup, password });
      toast.success(t("wallets.security.backup.restored"));
      onClose();
    } catch {
      // The error is rendered below from restore.error.
    }
  }

  const fileError = file && !file.check.ok ? t(FILE_PROBLEM[file.check.problem]) : null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("wallets.security.backup.restoreTitle")}</DialogTitle>
        <DialogDescription>{t("wallets.security.backup.restoreDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        <Alert>
          <InfoIcon />
          <AlertDescription>{t("wallets.security.backup.mergeRule")}</AlertDescription>
        </Alert>
        <FieldGroup>
          <Field data-invalid={Boolean(fileError) || undefined}>
            <FieldLabel htmlFor="restore-file">{t("wallets.security.backup.file")}</FieldLabel>
            <Input
              id="restore-file"
              size="xl"
              type="file"
              accept="application/json,.json"
              onChange={(e) => void pick(e.target.files?.[0])}
              aria-invalid={Boolean(fileError)}
              aria-describedby="restore-file-help"
            />
            {fileError ? (
              <FieldError id="restore-file-help">{fileError}</FieldError>
            ) : ready ? (
              <FieldDescription id="restore-file-help">
                {t.plural("wallets.security.backup.fileSummary", ready.summary.wallets, { date: formatDate(ready.summary.createdAt) })}{" "}
                {ready.summary.hasPhrase ? t("wallets.security.backup.fileHasPhrase") : t("wallets.security.backup.fileNoPhrase")}
              </FieldDescription>
            ) : (
              <FieldDescription id="restore-file-help">{t("wallets.security.backup.fileLocal")}</FieldDescription>
            )}
          </Field>
          <Field data-invalid={restore.isError || undefined}>
            <FieldLabel htmlFor="restore-password">{t("wallets.security.backup.filePassword")}</FieldLabel>
            <Input
              id="restore-password"
              size="xl"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={restore.isError}
              aria-describedby="restore-password-help"
            />
            {restore.isError ? (
              <FieldError id="restore-password-help">{restore.error.message}</FieldError>
            ) : (
              <FieldDescription id="restore-password-help">{t("wallets.security.backup.fileHelp")}</FieldDescription>
            )}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!ready || !password} loading={restore.isPending}>
            <UploadIcon data-icon="inline-start" />
            {t("wallets.security.backup.restoreSubmit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
