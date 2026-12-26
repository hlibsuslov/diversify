import { markOwn } from "@/features/live/own-actions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BridgeOp, BridgeOpResolve } from "@diversify/shared";
import { transferPhase } from "@/features/activity/transfer-model";
import { useTokensOnChains } from "@/hooks/use-tokens";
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
    mutationFn: ({ id, ...body }: { id: string } & Omit<BridgeOpResolve, "confirm">) => {
      markOwn(`move:${id}`);
      return api.post<BridgeOp>(`/crosschain/bridges/${encodeURIComponent(id)}/resolve`, { ...body, confirm: true });
    },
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

/** Owner only: a transfer that asked for recovery goes on from the step it stopped at. A refusal is shown by the default toast. */
export function useResumeTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (op: BridgeOp) => {
      markOwn(`move:${op.id}`);
      return api.post<BridgeOp>(`/crosschain/bridges/${encodeURIComponent(op.id)}/resume`);
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: qk.bridges }), qc.invalidateQueries({ queryKey: qk.overview })]),
  });
}

/** A strategy's first lane transfer waiting for the owner (ADR 0005): a live lane transfer still PLANNED. */
export const isLaneProposal = (op: BridgeOp): boolean => op.kind === "lane" && op.mode === "live" && op.state === "PLANNED";

/**
 * Owner only: approve a strategy's proposed lane transfer (its exact plan), or say "Not now" (cancel: the money stays owed, the engine
 * asks again later). The caller shows the server's refusal itself.
 */
export function useLaneProposal() {
  const qc = useQueryClient();
  const settle = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: qk.bridges }),
      qc.invalidateQueries({ queryKey: qk.strategies }),
      qc.invalidateQueries({ queryKey: qk.overview }),
    ]);
  const approve = useMutation({
    meta: { silent: true },
    mutationFn: (op: BridgeOp) => api.post<BridgeOp>(`/crosschain/bridges/${encodeURIComponent(op.id)}/approve`, { planHash: op.planHash, confirm: true }),
    onSettled: settle,
  });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: (op: BridgeOp) => api.post<BridgeOp>(`/crosschain/bridges/${encodeURIComponent(op.id)}/cancel`),
    onSettled: settle,
  });
  return { approve, decline };
}

/** The decimals of the coin each transfer sends, from the token catalog (shared with every other per-token lookup). */
export function useTransferDecimals(ops: readonly BridgeOp[]): (op: BridgeOp) => number | undefined {
  const refs = [...new Map(ops.map((op) => [`${op.sourceChain}:${op.sourceAsset}`, { chain: op.sourceChain, address: op.sourceAsset }])).values()];
  const tokens = useTokensOnChains(refs);
  return (op) => tokens.find((token) => token.chain === op.sourceChain && token.address === op.sourceAsset)?.decimals;
}
