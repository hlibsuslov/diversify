import { useState } from "react";
import { toast } from "sonner";
import { CHAINS, destinationAddresses, type Strategy, type Wallet } from "@diversify/shared";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { useErasesHistory } from "@/hooks/use-settings";
import { useStrategies } from "@/hooks/use-strategies";
import { useDeleteWallet } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

interface Props {
  wallet: Wallet;
  /** The strategies that are not archived and have it. */
  users: Strategy[];
  isPrimary: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Deletes a wallet and its key; the dialog says whether what it bought stays in the statistics (ADR 0029). While the server would refuse
 * for a reason known here, it says what to do first and asks nothing.
 */
export function DeleteWalletDialog({ wallet, users, isPrimary, open, onOpenChange }: Props) {
  const t = useT();
  const strategies = useStrategies();
  const remove = useDeleteWallet();
  const erases = useErasesHistory();
  const [ack, setAck] = useState(false);
  const names = (list: Strategy[]) => list.map((s) => s.name).join(", ");
  const here = wallet.address.toLowerCase();
  const senders = (strategies.data ?? []).filter((s) => destinationAddresses(s.destination).some((a) => a.toLowerCase() === here));
  // What is sent to a wallet without a key here stays as reachable once it is gone.
  const blocked =
    users.length > 0
      ? t("wallets.card.deleteUsed", { names: names(users) })
      : wallet.hasKey && senders.length > 0
        ? t("wallets.card.deleteReceives", { names: names(senders) })
        : wallet.hasKey && isPrimary
          ? t("wallets.card.deletePrimary", { chain: CHAINS[wallet.chain].name })
          : null;
  const kept = t(erases ? "common.historyErased" : "common.historyKept");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setAck(false);
      }}
      title={t("wallets.card.deleteTitle", { label: wallet.label })}
      description={blocked ?? `${t(wallet.hasKey ? "wallets.card.deleteWithKey" : "wallets.card.deleteWatch")} ${kept}`}
      confirmLabel={t("wallets.card.deleteConfirm")}
      variant="destructive"
      disabled={blocked !== null || (wallet.hasKey && !ack)}
      pending={remove.isPending}
      onConfirm={async () => {
        await remove.mutateAsync(wallet.id);
        toast.success(t("wallets.card.deleted", { label: wallet.label }));
      }}
    >
      {wallet.hasKey && blocked === null && (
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
