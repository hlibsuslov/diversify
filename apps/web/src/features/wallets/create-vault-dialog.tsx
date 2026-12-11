import { useState, type FormEvent } from "react";
import { CheckIcon, CircleIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import type { ChainKey } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Modal } from "@/components/common/modal";
import { hasWallet } from "@/features/auth/wallet-signin";
import { useCreateVault, type VaultStep } from "@/hooks/use-vault-create";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { chainShortName } from "./chain-names";

const STEPS: { step: VaultStep; label: MessageKey }[] = [
  { step: "connect", label: "wallets.vault.stepConnect" },
  { step: "prepare", label: "wallets.vault.stepPrepare" },
  { step: "sign", label: "wallets.vault.stepSign" },
  { step: "confirm", label: "wallets.vault.stepConfirm" },
];

function Progress({ current }: { current: VaultStep }) {
  const t = useT();
  const at = STEPS.findIndex((s) => s.step === current);
  return (
    <ol className="flex flex-col gap-2.5" aria-label={t("wallets.vault.progress")}>
      {STEPS.map((s, i) => (
        <li key={s.step} aria-current={i === at ? "step" : undefined} className={cn("flex items-center gap-3 text-base", i > at && "text-muted-foreground")}>
          <span className="flex size-6 items-center justify-center">
            {i < at ? (
              <CheckIcon className="size-5 text-success" aria-hidden="true" />
            ) : i === at ? (
              <Spinner className="size-5" />
            ) : (
              <CircleIcon className="size-4" aria-hidden="true" />
            )}
          </span>
          {t(s.label)}
        </li>
      ))}
    </ol>
  );
}

/** One transaction, signed by the owner's own wallet. Nothing is created until they confirm it. */
export function CreateVaultDialog({ chain, onClose }: { chain: ChainKey | null; onClose: () => void }) {
  const t = useT();
  const create = useCreateVault();
  const [label, setLabel] = useState(() => t("wallets.vault.defaultName"));
  const [step, setStep] = useState<VaultStep>("connect");
  const walletFound = hasWallet("evm");
  const busy = create.isPending;

  function close() {
    if (busy) return;
    create.reset();
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!chain || busy || !label.trim()) return;
    try {
      const { confirmed } = await create.mutateAsync({ chain, label: label.trim(), onStep: setStep });
      toast.success(confirmed ? t("wallets.vault.ready") : t("wallets.vault.created"), {
        description: confirmed ? undefined : t("wallets.vault.stillConfirming"),
      });
      create.reset();
      onClose();
    } catch {
      // The message renders below the form.
    }
  }

  return (
    <Modal
      open={chain !== null}
      onOpenChange={(o) => !o && close()}
      size="sm"
      title={t("wallets.vault.title")}
      description={chain ? t("wallets.vault.desc", { chain: chainShortName(chain) }) : undefined}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form="create-vault-form" size="lg" disabled={!walletFound || busy || !label.trim()}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? t("wallets.vault.creating") : t("wallets.vault.connectCreate")}
          </Button>
        </>
      }
    >
      <form id="create-vault-form" onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        {!walletFound && (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>{t("auth.walletErrors.noEvm")}</AlertDescription>
          </Alert>
        )}
        {busy ? (
          <Progress current={step} />
        ) : (
          <Field>
            <FieldLabel htmlFor="vault-label">{t("wallets.vault.name")}</FieldLabel>
            <Input id="vault-label" value={label} maxLength={64} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
            <FieldDescription>{t("wallets.vault.nameHelp")}</FieldDescription>
          </Field>
        )}
        {create.isError && <FieldError role="alert">{create.error.message}</FieldError>}
      </form>
    </Modal>
  );
}
