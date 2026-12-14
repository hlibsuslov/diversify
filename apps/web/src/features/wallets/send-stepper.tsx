import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * The stages a transfer can show. "from" only when the wallet was picked for the owner; "recipient" is left out when the owner
 * already chose one (a saved address's Send button) until they ask to change it.
 */
export type SendStep = "from" | "amount" | "recipient" | "review" | "result";

const LABEL: Record<SendStep, MessageKey> = {
  from: "wallets.transfer.stepFrom",
  amount: "wallets.transfer.stepAmount",
  recipient: "wallets.transfer.stepRecipient",
  review: "wallets.transfer.stepReview",
  result: "wallets.transfer.stepResult",
};

/**
 * Where the owner is: a thin segmented line (done and current segments filled, the rest neutral) under the current stage's name and
 * "2 of 4". Every stage keeps its name for screen readers.
 */
export function TransferProgress({ steps, step }: { steps: readonly SendStep[]; step: SendStep }) {
  const t = useT();
  const at = Math.max(0, steps.indexOf(step));
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-baseline justify-between gap-3 text-xs" aria-hidden="true">
        <span className="font-medium text-foreground">{t(LABEL[step])}</span>
        <span className="text-muted-foreground tabular-nums">{t("wallets.transfer.stepOf", { at: at + 1, total: steps.length })}</span>
      </p>
      <ol aria-label={t("wallets.transfer.stepsLabel")} className="flex gap-1">
        {steps.map((s, i) => (
          <li key={s} aria-current={i === at ? "step" : undefined} className="flex-1">
            <span aria-hidden="true" className={cn("block h-1 rounded-full transition-colors duration-200", i <= at ? "bg-primary" : "bg-muted")} />
            <span className="sr-only">{t(LABEL[s])}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
