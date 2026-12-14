import { CheckIcon } from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export const SEND_STEPS = ["from", "what", "to", "review", "confirm", "result"] as const;
export type SendStep = (typeof SEND_STEPS)[number];

const LABEL: Record<SendStep, MessageKey> = {
  from: "wallets.transfer.stepFrom",
  what: "wallets.transfer.stepWhat",
  to: "wallets.transfer.stepTo",
  review: "wallets.transfer.stepReview",
  confirm: "wallets.transfer.stepConfirm",
  result: "wallets.transfer.stepResult",
};

/**
 * Where the owner is in the transfer: From, What, To, Review, Confirm, Result. Done steps are ticked and the current one is named;
 * the others keep their names for screen readers only, so six steps fit the window in any language.
 */
export function SendStepper({ step }: { step: SendStep }) {
  const t = useT();
  const at = SEND_STEPS.indexOf(step);
  return (
    <ol aria-label={t("wallets.transfer.stepsLabel")} className="flex min-w-0 items-center gap-1.5 text-xs">
      {SEND_STEPS.map((s, i) => {
        const done = i < at;
        const current = i === at;
        return (
          <li
            key={s}
            aria-current={current ? "step" : undefined}
            className={cn("flex min-w-0 items-center gap-1.5", i > 0 && "sm:before:h-px sm:before:w-4 sm:before:bg-border")}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium tabular-nums",
                done && "bg-success-soft text-success",
                current && "bg-primary text-primary-foreground",
                !done && !current && "bg-muted text-muted-foreground",
              )}
            >
              {done ? <CheckIcon className="size-3" /> : i + 1}
            </span>
            <span className={cn(current ? "truncate font-medium text-foreground" : "text-muted-foreground sr-only")}>{t(LABEL[s])}</span>
          </li>
        );
      })}
    </ol>
  );
}
