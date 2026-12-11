import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthAdmin } from "@diversify/shared";
import { api } from "@/lib/api";

/** Not under "session": sign-out clears everything except that prefix, and this list belongs to one owner. */
export const SIGN_IN_WALLETS_KEY = ["sign-in-wallets"] as const;

/** Wallets that can sign in. Wallet-session only, so callers pass `enabled` false in no-login mode. */
export function useSignInWallets(enabled = true) {
  return useQuery({ queryKey: SIGN_IN_WALLETS_KEY, queryFn: () => api.get<AuthAdmin[]>("/auth/admins"), enabled });
}

export function useUnlinkWallet() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (w: Pick<AuthAdmin, "kind" | "address">) => api.delete<AuthAdmin[]>(`/auth/admins/${w.kind}/${w.address}`),
    onSuccess: (list) => qc.setQueryData(SIGN_IN_WALLETS_KEY, list),
  });
}
