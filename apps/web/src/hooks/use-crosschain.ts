import { useMutation } from "@tanstack/react-query";
import type { CrossChainPreview, CrossChainPreviewRequest } from "@diversify/shared";
import { api } from "@/lib/api";

/** Compares routes for putting money into an asset across chains. Read-only: nothing is sent or approved. */
export const useCrossChainPreview = () =>
  useMutation({ mutationFn: (req: CrossChainPreviewRequest) => api.post<CrossChainPreview>("/crosschain/preview", req) });
