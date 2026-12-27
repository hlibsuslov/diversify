import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VaultBackup, VaultStatus } from "@diversify/shared";
import type { Answers } from "@/components/common/mascot-answers";
import { react } from "@/features/live/engine-news";
import type { SeedCreate, SeedPhrase } from "@/lib/types";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useVault() {
  return useQuery({ queryKey: qk.vault, queryFn: () => api.get<VaultStatus>("/vault"), staleTime: 30_000 });
}

/** How long the unlock screen says that the vault has opened, and setup that all is backed up, before the app takes its place. */
export const OPENED_MS = 700;

/** The vault has opened: the mascot in the app greets whoever comes in. */
export function appOpens(qc: QueryClient): void {
  react("hello");
  setTimeout(() => void qc.invalidateQueries(), OPENED_MS);
}

/** Creates the vault (first run) or unlocks it. Errors are rendered by the form, not toasted. */
export function useVaultSetup(mode: "init" | "unlock") {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (password: string) => api.post<VaultStatus>(`/vault/${mode}`, { password }),
    onSuccess: () => {
      if (mode === "unlock") return appOpens(qc);
      react("hello");
      return qc.invalidateQueries();
    },
  });
}

export function useVaultLock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<VaultStatus>("/vault/lock"),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

const secret = (answers: Answers) => ({ meta: { silent: true, answers }, gcTime: 0 }) as const;

/** Generates or imports the recovery phrase. For "generate" the phrase is returned once. */
export function useCreateSeed() {
  const qc = useQueryClient();
  return useMutation({
    ...secret(({ mode }: SeedCreate) => (mode === "generate" ? "shy" : "nod")),
    mutationFn: (input: SeedCreate) => api.post<SeedPhrase>("/vault/seed", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

export function useRevealSeed() {
  return useMutation({ ...secret("shy"), mutationFn: (password: string) => api.post<SeedPhrase>("/vault/seed/reveal", { password }) });
}

export function useConfirmSeedBackup() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true, answers: "glad" },
    mutationFn: () => api.post<VaultStatus>("/vault/seed/confirm-backup", {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

/** A change removes every passkey on the server, so the vault queries (passkeys included) are read again afterwards. */
export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    ...secret("nod"),
    mutationFn: (v: { current: string; next: string }) => api.post<void>("/vault/password", v),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

export function useBackupVault() {
  return useMutation({ ...secret("nod"), mutationFn: (password: string) => api.post<VaultBackup>("/vault/backup", { password }) });
}

export function useRestoreVault() {
  const qc = useQueryClient();
  return useMutation({
    ...secret("nod"),
    mutationFn: (v: { backup: VaultBackup; password: string }) => api.post<VaultStatus>("/vault/restore", v),
    onSuccess: () => qc.invalidateQueries(),
  });
}
