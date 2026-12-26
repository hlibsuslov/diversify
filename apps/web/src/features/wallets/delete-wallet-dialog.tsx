import { useState } from "react";
import { toast } from "sonner";
import type { Strategy, Wallet } from "@diversify/shared";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { useErasesHistory } from "@/hooks/use-settings";
import { useDeleteWallet } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

interface Props {
  wallet: Wallet;
  /** The strategies that are not archived and have it: while there is one the server refuses, so nothing is asked. */
  users: Strategy[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Deletes a wallet and its key; the dialog says whether what it bought stays in the statistics (ADR 0029). */
export function DeleteWalletDialog({ wallet, users, open, onOpenChange }: Props) {
  const t = useT();
  const remove = useDeleteWallet();
  const erases = useErasesHistory();
  const [ack, setAck] = useState(false);
  const used = users.length > 0;
  const kept = t(erases ? "common.historyErased" : "common.historyKept");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setAck(false);
      }}
      title={t("wallets.card.deleteTitle", { label: wallet.label })}
      description={
        used
          ? t("wallets.card.deleteUsed", { names: users.map((s) => s.name).join(", ") })
          : `${t(wallet.hasKey ? "wallets.card.deleteWithKey" : "wallets.card.deleteWatch")} ${kept}`
      }
      confirmLabel={t("wallets.card.deleteConfirm")}
      variant="destructive"
      disabled={used || (wallet.hasKey && !ack)}
      pending={remove.isPending}
      onConfirm={async () => {
        await remove.mutateAsync(wallet.id);
        toast.success(t("wallets.card.deleted", { label: wallet.label }));
      }}
    >
      {wallet.hasKey && !used && (
        <Field orientation="horizontal">
          <Checkbox id={`ack-${wallet.id}`} checked={ack} onCheckedChange={(v) => setAck(v === true)} />
          <FieldLabel htmlFor={`ack-${wallet.id}`} className="font-normal">
            {t("wallets.card.ack")}
          </FieldLabel>
        </Field>
      )}
    </ConfirmDialog>
  );
}
