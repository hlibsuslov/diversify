import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { REPAIR_CONFIRMATION, type BooksReport, type RepairRequest, type RepairResult } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** The last scheduled check of the books; the server looks every five minutes and says so on the stream. */
export function useBooks() {
  return useQuery({ queryKey: qk.books, queryFn: ({ signal }) => api.get<BooksReport>("/diagnostics/books", undefined, signal), refetchInterval: 5 * 60_000 });
}

/** Owner only: gives buys' money back to their pots, or settles a withdrawal as sent. The caller shows a refusal itself. */
export function useRepair() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: Omit<RepairRequest, "confirm">) =>
      api.post<RepairResult>("/diagnostics/reconciliation/repair", { ...body, confirm: REPAIR_CONFIRMATION }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.books }),
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
        qc.invalidateQueries({ queryKey: qk.overview }),
      ]),
  });
}

/** Owner only: takes blocks that could not be read for deposits off the list, once the owner looked at the wallet. */
export function useDismissGap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<void>(`/diagnostics/scan-gaps/${encodeURIComponent(id)}/dismiss`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.books }),
  });
}
