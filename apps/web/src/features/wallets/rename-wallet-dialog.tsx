import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import type { Wallet } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useUpdateWallet } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

const MAX_LABEL = 64;

/** The wallet's name, as the card and the pickers show it. The address and the key are untouched. */
export function RenameWalletDialog({ wallet, open, onOpenChange }: { wallet: Wallet; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  return (
    <Modal open={open} onOpenChange={onOpenChange} size="sm" title={t("wallets.card.renameTitle")}>
      {open && <RenameForm key={wallet.id} wallet={wallet} onDone={() => onOpenChange(false)} />}
    </Modal>
  );
}

function RenameForm({ wallet, onDone }: { wallet: Wallet; onDone: () => void }) {
  const t = useT();
  const update = useUpdateWallet();
  const [label, setLabel] = useState(wallet.label);
  const next = label.trim();
  const unchanged = next === wallet.label;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!next || unchanged) return;
    update.mutate(
      { id: wallet.id, label: next },
      {
        onSuccess: () => {
          toast.success(t("wallets.card.renamed", { label: next }));
          onDone();
        },
      },
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor={`rename-${wallet.id}`}>{t("wallets.card.renameLabel")}</FieldLabel>
        <Input id={`rename-${wallet.id}`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={MAX_LABEL} autoComplete="off" autoFocus />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!next || unchanged || update.isPending}>
          {update.isPending && <Spinner data-icon="inline-start" />}
          {t("wallets.card.renameSave")}
        </Button>
      </div>
    </form>
  );
}
