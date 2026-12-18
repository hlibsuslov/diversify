import type { ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/common/notice";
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
        <Notice
          contentRole="alert"
          tone="danger"
          title={<h1 className="font-semibold">{t("auth.vault.cannotReach")}</h1>}
          detail={vault.error.message}
          actions={
            <Button disabled={vault.isFetching} onClick={() => void vault.refetch()}>
              <RefreshCwIcon data-icon="inline-start" className={vault.isFetching ? "motion-safe:animate-spin" : undefined} />
              {t("common.tryAgain")}
            </Button>
          }
        />
      </QuietShell>
    );
  }
  if (vault.data.initialized && !vault.data.unlocked) return <UnlockVault />;
  return <SetupGate>{children}</SetupGate>;
}
