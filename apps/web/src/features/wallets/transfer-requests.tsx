import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CHAINS, type ChainKey, type TransferRequest, type Wallet } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TokenAmount } from "@/components/common/token-amount";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useT } from "@/lib/i18n";

const KEY = ["transfer-requests", "pending"] as const;

/** Transfers an agent asked for between the owner's wallets: they move only once the owner approves here. */
export function TransferRequests({ wallets }: { wallets: Wallet[] }) {
  const t = useT();
  const qc = useQueryClient();
  const pending = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<TransferRequest[]>("/transfer-requests", { status: "pending" }),
    refetchInterval: 30_000,
  });
  const [approving, setApproving] = useState<TransferRequest | null>(null);
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "reject" }) => api.post<TransferRequest>(`/transfer-requests/${v.id}/${v.decision}`, {}),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["transfer-requests"] });
      void qc.invalidateQueries({ queryKey: ["wallets"] });
      if (r.status === "approved") toast.success(t("wallets.transferRequests.approved"));
      else toast(t("wallets.transferRequests.rejected"));
    },
  });
  const requests = pending.data ?? [];
  if (!requests.length) return null;
  const label = (id: string) => wallets.find((w) => w.id === id)?.label ?? id.slice(0, 8);

  return (
    <section aria-label={t("wallets.transferRequests.title")} className="flex flex-col gap-2">
      {requests.map((r) => (
        <Alert key={r.id} variant="warning">
          <AlertDescription className="flex flex-col gap-2">
            <p className="font-medium text-foreground">
              {t("wallets.transferRequests.line", {
                from: label(r.fromWalletId),
                to: label(r.toWalletId),
                chain: CHAINS[r.chain as ChainKey]?.name ?? r.chain,
              })}
            </p>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {r.assets.map((a) => (
                <li key={a.asset}>
                  <TokenAmount chain={r.chain as ChainKey} asset={a.asset} amount={a.amount} />
                </li>
              ))}
            </ul>
            {r.note && <p className="text-sm break-words">{t("wallets.transferRequests.note", { note: r.note })}</p>}
            <p className="text-xs text-muted-foreground">{t("wallets.transferRequests.meta", { who: r.requestedBy, until: formatDateTime(r.expiresAt) })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "reject" })}>
                {t("wallets.transferRequests.reject")}
              </Button>
              <Button size="sm" disabled={decide.isPending} onClick={() => setApproving(r)}>
                {t("wallets.transferRequests.approve")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ))}
      <ConfirmDialog
        open={approving !== null}
        onOpenChange={(open) => !open && setApproving(null)}
        title={t("wallets.transferRequests.confirmTitle")}
        description={
          approving
            ? t("wallets.transferRequests.confirmDesc", { from: label(approving.fromWalletId), to: label(approving.toWalletId), address: approving.toAddress })
            : ""
        }
        confirmLabel={t("wallets.transferRequests.approve")}
        pending={decide.isPending}
        onConfirm={async () => {
          if (approving) await decide.mutateAsync({ id: approving.id, decision: "approve" });
          setApproving(null);
        }}
      />
    </section>
  );
}
