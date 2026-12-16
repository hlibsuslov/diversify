import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VaultBackup, VaultStatus } from "@diversify/shared";
import type { SeedCreate, SeedPhrase } from "@/lib/types";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useVault() {
  return useQuery({ queryKey: qk.vault, queryFn: () => api.get<VaultStatus>("/vault"), staleTime: 30_000 });
}

/** Creates the vault (first run) or unlocks it. Errors are rendered by the form, not toasted. */
export function useVaultSetup(mode: "init" | "unlock") {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (password: string) => api.post<VaultStatus>(`/vault/${mode}`, { password }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useVaultLock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<VaultStatus>("/vault/lock"),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

const secret = { meta: { silent: true }, gcTime: 0 } as const;

/** Generates or imports the recovery phrase. For "generate" the phrase is returned once. */
export function useCreateSeed() {
  const qc = useQueryClient();
  return useMutation({
    ...secret,
    mutationFn: (input: SeedCreate) => api.post<SeedPhrase>("/vault/seed", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

export function useRevealSeed() {
  return useMutation({ ...secret, mutationFn: (password: string) => api.post<SeedPhrase>("/vault/seed/reveal", { password }) });
}

export function useConfirmSeedBackup() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: () => api.post<VaultStatus>("/vault/seed/confirm-backup", {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

/** A change removes every passkey on the server, so the vault queries (passkeys included) are read again afterwards. */
export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    ...secret,
    mutationFn: (v: { current: string; next: string }) => api.post<void>("/vault/password", v),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.vault }),
  });
}

export function useBackupVault() {
  return useMutation({ ...secret, mutationFn: (password: string) => api.post<VaultBackup>("/vault/backup", { password }) });
}

export function useRestoreVault() {
  const qc = useQueryClient();
  return useMutation({
    ...secret,
    mutationFn: (v: { backup: VaultBackup; password: string }) => api.post<VaultStatus>("/vault/restore", v),
    onSuccess: () => qc.invalidateQueries(),
  });
}
