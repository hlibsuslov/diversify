import { useState } from "react";
import { CheckIcon, CircleIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import type { ChainKey } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { Figure } from "@/components/common/mascot-play";
import { FORM_WINDOW, WindowForm, writingMood } from "@/components/common/window-form";
import { hasWallet } from "@/features/auth/wallet-signin";
import { says } from "@/features/live/toast-mood";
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
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={chain !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className={FORM_WINDOW}>{chain && <VaultForm chain={chain} onBusy={setBusy} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

/** What the mascot does while the wallet is created: it links the two, waits, writes and watches for the confirmation. */
const STEP_MOOD: Record<VaultStep, Figure> = { connect: "connect", prepare: "wait", sign: "sign", confirm: "confirm" };

function VaultForm({ chain, onBusy, onClose }: { chain: ChainKey; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const t = useT();
  const create = useCreateVault();
  const defaultName = t("wallets.vault.defaultName");
  const [label, setLabel] = useState(defaultName);
  const [step, setStep] = useState<VaultStep>("connect");
  const walletFound = hasWallet("evm");
  const busy = create.isPending;

  async function submit() {
    onBusy(true);
    try {
      const { confirmed } = await create.mutateAsync({ chain, label: label.trim(), onStep: setStep });
      toast.success(confirmed ? t("wallets.vault.ready") : t("wallets.vault.created"), {
        description: confirmed ? undefined : t("wallets.vault.stillConfirming"),
        ...says(confirmed ? "glad" : "wait"),
      });
      onClose();
    } catch {
      // The message renders below the form.
    } finally {
      onBusy(false);
    }
  }

  return (
    <WindowForm
      mood={busy ? STEP_MOOD[step] : writingMood(label === defaultName ? "" : label)}
      title={t("wallets.vault.title")}
      description={t("wallets.vault.desc", { chain: chainShortName(chain) })}
      error={create.error?.message}
      submitLabel={busy ? t("wallets.vault.creating") : t("wallets.vault.connectCreate")}
      ready={walletFound && Boolean(label.trim())}
      pending={busy}
      onSubmit={submit}
      onCancel={onClose}
    >
      {!walletFound && (
        <Alert variant="warning" icon={<TriangleAlertIcon />}>
          <AlertDescription>{t("auth.walletErrors.noEvm")}</AlertDescription>
        </Alert>
      )}
      {busy ? (
        <Progress current={step} />
      ) : (
        <Field>
          <FieldLabel htmlFor="vault-label">{t("wallets.vault.name")}</FieldLabel>
          <Input
            id="vault-label"
            size="xl"
            value={label}
            maxLength={64}
            onChange={(e) => setLabel(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            autoComplete="off"
            autoFocus
          />
          <FieldDescription>{t("wallets.vault.nameHelp")}</FieldDescription>
        </Field>
      )}
    </WindowForm>
  );
}
