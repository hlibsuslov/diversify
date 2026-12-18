import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BridgeOp, BridgeOpResolve, Token } from "@diversify/shared";
import { transferPhase } from "@/features/activity/transfer-model";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** Every bridge operation: the engine's lane transfers between a strategy's chains and the owner's own bridges. */
export function useBridgeOps(opts: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: opts.enabled ?? true,
    queryKey: qk.bridges,
    queryFn: ({ signal }) => api.get<BridgeOp[]>("/crosschain/bridges", undefined, signal),
    // The server pushes nothing about transfers: follow the ones still moving.
    refetchInterval: (query) => (query.state.data?.some((op) => transferPhase(op) === "moving") ? 15_000 : false),
  });
}

/**
 * Owner only: says what became of a lane transfer that stopped for them. The caller shows the server's refusal itself (a missing
 * deposit, a wrong amount), so no toast. Refreshes what a settled transfer changes: the list, the deposits it releases, the balances.
 */
export function useResolveTransfer() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ id, ...body }: { id: string } & Omit<BridgeOpResolve, "confirm">) =>
      api.post<BridgeOp>(`/crosschain/bridges/${encodeURIComponent(id)}/resolve`, { ...body, confirm: true }),
    // Also after a refusal: "the transfer moved" means the list on screen is out of date.
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.bridges }),
        qc.invalidateQueries({ queryKey: qk.depositsAll }),
        qc.invalidateQueries({ queryKey: qk.wallets }),
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}

/** The decimals of the coin each transfer sends, from the token catalog (shared with every other per-token lookup). */
export function useTransferDecimals(ops: readonly BridgeOp[]): (op: BridgeOp) => number | undefined {
  const keys = [...new Set(ops.map((op) => `${op.sourceChain}:${op.sourceAsset}`))];
  const results = useQueries({
    queries: keys.map((key) => {
      const [chain = "", asset = ""] = key.split(":");
      return {
        queryKey: qk.token(chain, asset),
        queryFn: () => api.get<Token>(`/tokens/${chain}/${asset}`),
        staleTime: 60_000,
        retry: false,
      };
    }),
  });
  const decimals = new Map(keys.map((key, i) => [key, results[i]?.data?.decimals] as const));
  return (op) => decimals.get(`${op.sourceChain}:${op.sourceAsset}`);
}
