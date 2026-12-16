import { VAULT_BACKUP_FORMAT, VaultBackup } from "@diversify/shared";

/** Why a picked file can't be restored, before anything is sent: not JSON, not a vault backup, or a version this app can't read. */
export type BackupFileProblem = "json" | "format" | "version";

export type BackupFileCheck =
  | { ok: true; backup: VaultBackup; summary: { createdAt: string; wallets: number; withKeys: number; hasPhrase: boolean } }
  | { ok: false; problem: BackupFileProblem };

/**
 * Reads a backup file's text the way the server will: only the schema is checked here, nothing is decrypted. The summary
 * (date, wallet count, whether a phrase is inside) holds no secret: those fields sit in the file in plain text.
 */
export function readBackupFile(text: string): BackupFileCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: "json" };
  }
  const head = parsed !== null && typeof parsed === "object" ? (parsed as { format?: unknown; version?: unknown }) : {};
  if (head.format === VAULT_BACKUP_FORMAT && head.version !== 1) return { ok: false, problem: "version" };
  const check = VaultBackup.safeParse(parsed);
  if (!check.success) return { ok: false, problem: "format" };
  const backup = check.data;
  return {
    ok: true,
    backup,
    summary: {
      createdAt: backup.createdAt,
      wallets: backup.wallets.length,
      withKeys: backup.wallets.filter((w) => w.secret !== null).length,
      hasPhrase: backup.seed !== null,
    },
  };
}
