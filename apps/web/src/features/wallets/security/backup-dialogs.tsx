import { useState, type FormEvent } from "react";
import { DownloadIcon, UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { VaultBackup } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useBackupVault, useRestoreVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";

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
      <DialogContent className="sm:max-w-md">{open && <DownloadForm onClose={() => onOpenChange(false)} />}</DialogContent>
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
          <Button type="submit" disabled={!password || backup.isPending}>
            {backup.isPending ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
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
      <DialogContent className="sm:max-w-md">{open && <RestoreForm onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function RestoreForm({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const restore = useRestoreVault();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      return setFileError(t("wallets.security.backup.invalidJson"));
    }
    const check = VaultBackup.safeParse(parsed);
    if (!check.success) return setFileError(t("wallets.security.backup.notBackup"));
    try {
      await restore.mutateAsync({ backup: check.data, password });
      toast.success(t("wallets.security.backup.restored"));
      onClose();
    } catch {
      // The error is rendered below from restore.error.
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("wallets.security.backup.restoreTitle")}</DialogTitle>
        <DialogDescription>{t("wallets.security.backup.restoreDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        <FieldGroup>
          <Field data-invalid={Boolean(fileError) || undefined}>
            <FieldLabel htmlFor="restore-file">{t("wallets.security.backup.file")}</FieldLabel>
            <Input
              id="restore-file"
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setFileError(null);
              }}
              aria-invalid={Boolean(fileError)}
            />
            {fileError && <FieldError>{fileError}</FieldError>}
          </Field>
          <Field data-invalid={restore.isError || undefined}>
            <FieldLabel htmlFor="restore-password">{t("wallets.security.backup.filePassword")}</FieldLabel>
            <Input
              id="restore-password"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={restore.isError}
            />
            {restore.isError ? <FieldError>{restore.error.message}</FieldError> : <FieldDescription>{t("wallets.security.backup.fileHelp")}</FieldDescription>}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="destructive" disabled={!file || !password || restore.isPending}>
            {restore.isPending ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
            {t("wallets.security.restore")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
