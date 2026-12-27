import { useState } from "react";
import { toast } from "sonner";
import type { Wallet } from "@diversify/shared";
import { play } from "@/components/common/mascot-stage";
import { FORM_WINDOW, WindowForm } from "@/components/common/window-form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useUpdateWallet } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

const MAX_LABEL = 64;

/** The wallet's name, as the card and the pickers show it. The address and the key are untouched. */
export function RenameWalletDialog({ wallet, open, onOpenChange }: { wallet: Wallet; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={FORM_WINDOW} aria-describedby={undefined}>
        <RenameForm key={wallet.id} wallet={wallet} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ wallet, onDone }: { wallet: Wallet; onDone: () => void }) {
  const t = useT();
  const update = useUpdateWallet({ silent: true });
  const [label, setLabel] = useState(wallet.label);
  const next = label.trim();
  const changed = next !== wallet.label;
  const id = `rename-${wallet.id}`;

  const save = () =>
    update.mutate(
      { id: wallet.id, label: next },
      {
        onSuccess: () => {
          toast.success(t("wallets.card.renamed", { label: next }));
          play("nod");
          onDone();
        },
      },
    );

  return (
    <WindowForm
      mood={changed && next ? "sign" : "login"}
      title={t("wallets.card.renameTitle")}
      submitLabel={t("wallets.card.renameSave")}
      ready={Boolean(next) && changed}
      pending={update.isPending}
      onSubmit={save}
      onCancel={onDone}
    >
      <Field data-invalid={update.isError || undefined}>
        <FieldLabel htmlFor={id}>{t("wallets.card.renameLabel")}</FieldLabel>
        <Input
          id={id}
          size="xl"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          maxLength={MAX_LABEL}
          autoComplete="off"
          autoFocus
          aria-invalid={update.isError}
          aria-describedby={update.isError ? `${id}-error` : undefined}
        />
        {update.isError && <FieldError id={`${id}-error`}>{update.error.message}</FieldError>}
      </Field>
    </WindowForm>
  );
}
