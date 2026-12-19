import { useMutation, useQuery } from "@tanstack/react-query";
import type { CrossChainPreview, CrossChainPreviewRequest, LanePreview, LanePreviewRequest } from "@diversify/shared";
import { api } from "@/lib/api";

/** Compares routes for putting money into an asset across chains. Read-only: nothing is sent or approved. */
export const useCrossChainPreview = () =>
  useMutation({ mutationFn: (req: CrossChainPreviewRequest) => api.post<CrossChainPreview>("/crosschain/preview", req) });

/** Splits a deposit over a basket's chains and prices each move. Read-only arithmetic. */
export const useLanePreview = () => useMutation({ mutationFn: (req: LanePreviewRequest) => api.post<LanePreview>("/crosschain/lanes/preview", req) });

/** The same preview, read for a view that follows the form (cached per request; null asks nothing). */
export const useLanePreviewOf = (req: LanePreviewRequest | null) =>
  useQuery({
    queryKey: ["crosschain", "lanes-preview", req],
    queryFn: () => api.post<LanePreview>("/crosschain/lanes/preview", req),
    enabled: req !== null,
    staleTime: 60_000,
    retry: false,
  });
