import type { ReactNode } from "react";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AuthHeading } from "./auth-layout";

/** The whole first run, from an empty server to Home. Without wallet sign-in it starts at the password. */
export type SetupStepId = "code" | "wallet" | "password" | "phrase";
const LABELS: Record<SetupStepId, MessageKey> = {
  code: "auth.signIn.setupCode",
  wallet: "auth.setup.stepWallet",
  password: "auth.setup.stepPassword",
  phrase: "auth.setup.stepPhrase",
};
const stepsFor = (withWallet: boolean): SetupStepId[] => (withWallet ? ["code", "wallet", "password", "phrase"] : ["password", "phrase"]);

/** One quiet segment per step, filled up to the current one; the step names are for screen readers. */
export function SetupProgress({ step, withWallet = true }: { step: SetupStepId; withWallet?: boolean }) {
  const t = useT();
  const steps = stepsFor(withWallet);
  const index = steps.indexOf(step);
  return (
    <ol className="mx-auto flex w-40 gap-1.5" aria-label={t("auth.setup.progress")}>
      {steps.map((id, i) => (
        <li
          key={id}
          aria-current={i === index ? "step" : undefined}
          className={cn("h-1 flex-1 rounded-full transition-colors duration-500", i <= index ? "bg-primary" : "bg-border")}
        >
          <span className="sr-only">
            {t(LABELS[id])}
            {i < index && t("auth.setup.stepDoneSr")}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function SetupHeading({ step, withWallet = true, title, children }: { step: SetupStepId; withWallet?: boolean; title: string; children?: ReactNode }) {
  const t = useT();
  const steps = stepsFor(withWallet);
  return (
    <div>
      <p className="sr-only">{t("auth.setup.stepOf", { n: steps.indexOf(step) + 1, total: steps.length })}</p>
      <AuthHeading title={title} description={children} />
    </div>
  );
}
