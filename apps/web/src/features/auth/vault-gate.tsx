import type { ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { FullscreenLoader, QuietShell } from "./auth-layout";
import { SetupGate } from "./setup-flow";
import { UnlockVault } from "./unlock-vault";

/** Second gate: no vault yet runs the setup stepper, a locked one asks for the password, then the app (or the rest of setup). */
export function VaultGate({ children }: { children: ReactNode }) {
  const vault = useVault();
  const t = useT();
  if (vault.isPending) return <FullscreenLoader label={t("auth.vault.checking")} />;
  if (vault.isError) {
    return (
      <QuietShell>
        <div role="alert" className="flex flex-col gap-2 text-center">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{t("auth.vault.cannotReach")}</h1>
          <p className="text-sm text-balance text-muted-foreground">{vault.error.message}</p>
        </div>
        <Button size="lg" className="h-11 w-full rounded-xl text-sm" disabled={vault.isFetching} onClick={() => void vault.refetch()}>
          <RefreshCwIcon data-icon="inline-start" className={vault.isFetching ? "motion-safe:animate-spin" : undefined} />
          {t("common.tryAgain")}
        </Button>
      </QuietShell>
    );
  }
  if (vault.data.initialized && !vault.data.unlocked) return <UnlockVault />;
  return <SetupGate>{children}</SetupGate>;
}
