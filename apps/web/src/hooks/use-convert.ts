import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConvertExecuteRequest, ConvertPreview, ConvertRequest, ConvertResult, WalletResiduals } from "@diversify/shared";
import type { z } from "zod";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** What a request carries: the protection limits are optional, the server fills in their defaults. */
export type ConvertRequestInput = z.input<typeof ConvertRequest>;

/** What the wallet holds that no strategy's pot owns and nothing in flight holds: the balances that can be converted. */
export function useWalletResiduals(walletId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: [...qk.balances(walletId ?? ""), "residuals"],
    queryFn: () => api.get<WalletResiduals>(`/wallets/${walletId}/residuals`),
    enabled: enabled && Boolean(walletId),
    staleTime: 15_000,
  });
}

/** The plan of a conversion: quotes, the executor's checks and the recipient. Nothing moves. */
export function useConvertPreview() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (request: ConvertRequestInput) => api.post<ConvertPreview>("/convert/preview", request),
  });
}

/** A preview of what closing a strategy would convert from its pot, kept in step with the choices made around it. */
export function useConvertPotPreview(request: ConvertRequestInput | null) {
  return useQuery({
    queryKey: ["convert", "pot-preview", request],
    queryFn: () => api.post<ConvertPreview>("/convert/preview", request),
    enabled: request !== null,
    staleTime: 20_000,
    retry: false,
  });
}

export function useConvertExecute() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (request: ConvertExecuteRequest) => api.post<ConvertResult>("/convert/execute", request),
    onSuccess: (_d, v) => Promise.all([qc.invalidateQueries({ queryKey: qk.balances(v.walletId) }), qc.invalidateQueries({ queryKey: qk.executionsAll })]),
  });
}

/** How an operation is going, per input, until every one has settled. */
export function useConvertStatus(groupId: string | null) {
  return useQuery({
    queryKey: qk.convertGroup(groupId),
    queryFn: () => api.get<ConvertResult>(`/convert/${encodeURIComponent(groupId ?? "")}`),
    enabled: groupId !== null,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && data.waiting + data.inFlight === 0 ? false : 3_000;
    },
  });
}
