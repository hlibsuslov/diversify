import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  TERMINAL_STATUSES,
  type Balance,
  type BuyFee,
  type ChainKey,
  type CloseTokenAccountsResult,
  type Deposit,
  type Execution,
  type GasStatus,
  type TokenAccounts,
  type Wallet,
  type WalletCreate,
  type WithdrawEstimate,
} from "@diversify/shared";
import type { ExecutionKind, Page, RevealedKey } from "@/lib/types";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useWallets() {
  return useQuery({ queryKey: qk.wallets, queryFn: () => api.get<Wallet[]>("/wallets") });
}

export function useWalletBalances(walletId: string | undefined) {
  return useQuery({
    queryKey: qk.balances(walletId ?? ""),
    queryFn: () => api.get<Balance[]>(`/wallets/${walletId}/balances`),
    enabled: Boolean(walletId),
    staleTime: 30_000,
    // A balance that couldn't be read is checked again in 30 s (the card says so), not left as an error.
    refetchInterval: (query) => (query.state.status === "error" ? 30_000 : false),
  });
}

/** Balances of several wallets at once, sharing the cache of useWalletBalances. */
export function useBalancesOf(walletIds: string[]) {
  return useQueries({
    queries: walletIds.map((id) => ({ queryKey: qk.balances(id), queryFn: () => api.get<Balance[]>(`/wallets/${id}/balances`), staleTime: 30_000 })),
  });
}

/**
 * Which of these wallets are proven empty and unused: every balance is zero and no deposit or trade ever touched them.
 * A wallet whose answers are still loading, or failed, is not in the set: it is never hidden on a guess.
 */
export function useEmptyUnused(wallets: Wallet[]): Set<string> {
  const first = (walletId: string) => ({ walletId, limit: 1, offset: 0 });
  const balances = useBalancesOf(wallets.map((w) => w.id));
  const deposits = useQueries({
    queries: wallets.map((w) => ({ queryKey: qk.deposits(first(w.id)), queryFn: () => api.get<Page<Deposit>>("/deposits", first(w.id)) })),
  });
  const executions = useQueries({
    queries: wallets.map((w) => ({ queryKey: qk.executions(first(w.id)), queryFn: () => api.get<Page<Execution>>("/executions", first(w.id)) })),
  });
  return new Set(
    wallets
      .filter((_, i) => balances[i]?.data?.every((b) => b.amount === "0") && deposits[i]?.data?.total === 0 && executions[i]?.data?.total === 0)
      .map((w) => w.id),
  );
}

export function useCreateWallet() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: WalletCreate) => api.post<Wallet>("/wallets", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.wallets }),
  });
}

export function useUpdateWallet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; label?: string; enabled?: boolean }) => api.patch<Wallet>(`/wallets/${id}`, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.wallets }),
  });
}

export function useDeleteWallet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/wallets/${id}`),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.wallets }), qc.invalidateQueries({ queryKey: qk.strategies })]),
  });
}

export function useWithdraw() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (v: {
      walletId: string;
      asset: string;
      amount: string;
      to: string;
      idempotencyKey?: string;
      groupId?: string;
      confirmNewAddress?: { password: string; saveAs?: string };
      /** Take money credited to strategies (ADR 0006): the owner's master password. */
      spendCommitted?: { password: string };
    }) => api.post<Execution>("/withdraw", { ...v, confirm: true }),
    onSuccess: (_d, v) => Promise.all([qc.invalidateQueries({ queryKey: qk.balances(v.walletId) }), qc.invalidateQueries({ queryKey: qk.executionsAll })]),
  });
}

/** Network fee and the most that can be sent, per asset, as the engine will reserve them (see GET /api/wallets/:id/withdraw-estimate). */
export function useWithdrawEstimates(walletId: string, assets: string[], to: string | undefined) {
  return useQueries({
    queries: assets.map((asset) => ({
      queryKey: [...qk.balances(walletId), "estimate", asset, to ?? ""],
      queryFn: () => api.get<WithdrawEstimate>(`/wallets/${walletId}/withdraw-estimate`, { asset, to }),
      staleTime: 30_000,
      // Picking a destination asks again (a contract recipient costs more gas); the last answer for the same asset stands in meanwhile.
      placeholderData: (previous: WithdrawEstimate | undefined) => (previous?.asset === asset ? previous : undefined),
      retry: false,
    })),
  });
}

/** The executions of one kind just queued, refreshed by the live stream and, until every one has settled, every few seconds. */
export function useTrackedExecutions(walletId: string, kind: ExecutionKind, ids: string[]) {
  return useQuery({
    queryKey: qk.executions({ walletId, kind, tracked: ids }),
    queryFn: ({ signal }) => api.get<Page<Execution>>("/executions", { walletId, kind, limit: 50 }, signal),
    enabled: ids.length > 0,
    select: (page) => page.items.filter((e) => ids.includes(e.id)),
    refetchInterval: (query) => {
      const items = query.state.data?.items.filter((e) => ids.includes(e.id)) ?? [];
      return items.length === ids.length && items.every((e) => TERMINAL_STATUSES.includes(e.status)) ? false : 3_000;
    },
  });
}

export function useWalletGas(walletId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: qk.gas(walletId ?? ""),
    queryFn: () => api.get<GasStatus>(`/wallets/${walletId}/gas`),
    enabled: Boolean(walletId) && enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** One buy's network fee on a chain, as the fee limit counts it; a vault wallet's buys cost more. */
export function useBuyFee(chain: ChainKey | undefined, walletId: string | undefined) {
  return useQuery({
    queryKey: qk.buyFee(chain ?? "", walletId ?? ""),
    queryFn: () => api.get<BuyFee>(`/chains/${chain}/buy-fee${walletId ? `?walletId=${encodeURIComponent(walletId)}` : ""}`),
    enabled: Boolean(chain),
    staleTime: 60_000,
    retry: false,
  });
}

export const useTrackedWithdrawals = (walletId: string, ids: string[]) => useTrackedExecutions(walletId, "withdraw", ids);

/** A Solana wallet's token accounts: which empty ones can be closed for their rent deposit, and why the others stay. Read from the chain every time. */
export function useTokenAccounts(walletId: string | undefined) {
  return useQuery({
    queryKey: qk.tokenAccounts(walletId ?? ""),
    queryFn: ({ signal }) => api.get<TokenAccounts>(`/wallets/${walletId}/token-accounts`, undefined, signal),
    enabled: Boolean(walletId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Queues the closing of token accounts (owner only). The same key asked again returns what the first call queued. */
export function useCloseTokenAccounts() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (v: { walletId: string; accounts: string[]; idempotencyKey: string }) =>
      api.post<CloseTokenAccountsResult>(`/wallets/${v.walletId}/close-token-accounts`, { accounts: v.accounts, idempotencyKey: v.idempotencyKey }),
    onSuccess: (_d, v) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.tokenAccounts(v.walletId) }),
        qc.invalidateQueries({ queryKey: qk.balances(v.walletId) }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
      ]),
  });
}

/** Sensitive: the server asks for the master password again. The result is never cached. */
export function useRevealWalletKey() {
  return useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: ({ id, password }: { id: string; password: string }) => api.post<RevealedKey>(`/wallets/${id}/reveal`, { password }),
  });
}

/** Wallets that hold a key and are nearly out of native coin for fees. */
/** Gas of every wallet that can trade: native balance, reserve, per-swap fee and how many swaps it pays for. */
export function useWalletsGas(): { wallet: Wallet; gas: GasStatus }[] {
  const wallets = useWallets();
  const keyed = (wallets.data ?? []).filter((w) => w.hasKey && w.enabled);
  const results = useQueries({
    queries: keyed.map((w) => ({
      queryKey: qk.gas(w.id),
      queryFn: () => api.get<GasStatus>(`/wallets/${w.id}/gas`),
      staleTime: 60_000,
      retry: false,
    })),
  });
  return keyed.flatMap((wallet, i) => {
    const gas = results[i]?.data;
    return gas ? [{ wallet, gas }] : [];
  });
}

export function useLowGasWallets(): { wallet: Wallet; gas: GasStatus }[] {
  return useWalletsGas().filter(({ gas }) => gas.low);
}

type PrimaryWalletsT = import("zod").infer<typeof import("@diversify/shared").PrimaryWallets>;

/** The owner's primary wallet per chain, and suggestions for chains without one. */
export function usePrimaryWallets() {
  return useQuery({ queryKey: ["primary-wallets"] as const, queryFn: () => api.get<PrimaryWalletsT>("/primary-wallets"), staleTime: 60_000 });
}

export function useSetPrimaryWallet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { chain: string; walletId: string }) => api.put(`/primary-wallets/${v.chain}`, { walletId: v.walletId }),
    // The primary wallet leaves the pool, and the one before it returns.
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["primary-wallets"] }), qc.invalidateQueries({ queryKey: qk.wallets })]),
  });
}
