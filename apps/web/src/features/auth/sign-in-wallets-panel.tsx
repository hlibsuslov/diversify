import { useState } from "react";
import { toast } from "sonner";
import type { AuthAdmin } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useSignInWallets, useUnlinkWallet } from "./sign-in-wallets";
import { WalletPicker } from "./wallet-picker";
import { useLinkWallet } from "./wallet-signin";

const same = (a: AuthAdmin, b: AuthAdmin) => a.kind === b.kind && a.address === b.address;

/** Wallets that can sign in, plus the buttons to add one. Shared by the account page and the setup stepper. */
export function SignInWalletsPanel() {
  const t = useT();
  const wallets = useSignInWallets();
  const link = useLinkWallet();
  const unlink = useUnlinkWallet();
  const [confirming, setConfirming] = useState<AuthAdmin | null>(null);
  const error = link.error ?? unlink.error;

  return (
    <div className="flex flex-col gap-4">
      {wallets.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("auth.wallets.loading")}>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : wallets.isError ? (
        <ErrorState error={wallets.error} onRetry={() => void wallets.refetch()} title={t("auth.wallets.loadError")} />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {wallets.data.map((w) => {
            const asking = confirming !== null && same(confirming, w);
            return (
              <li key={`${w.kind}:${w.address}`} className="flex min-h-12 items-center gap-3 py-1.5">
                <ChainIcon chain={w.kind === "evm" ? "ethereum" : "solana"} size={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-sm" title={w.address}>
                    {shortMiddle(w.address, 6, 4)}
                  </span>
                  <span className="block text-xs text-muted-foreground">{w.kind === "evm" ? "Ethereum" : "Solana"}</span>
                </span>
                {asking ? (
                  <span className="flex items-center gap-1">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(null)}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={unlink.isPending}
                      onClick={() => {
                        link.reset();
                        unlink.mutate(w, {
                          onSuccess: () => {
                            setConfirming(null);
                            toast.success(t("auth.wallets.unlinked"));
                          },
                        });
                      }}
                    >
                      {unlink.isPending && <Spinner data-icon="inline-start" />}
                      {t("auth.wallets.unlink")}
                    </Button>
                  </span>
                ) : (
                  <>
                    <CopyButton value={w.address} label={t("auth.wallets.copyAddress", { chain: w.kind === "evm" ? "Ethereum" : "Solana" })} />
                    {w.current ? (
                      <span className="shrink-0 text-right text-xs text-muted-foreground sm:w-28">{t("auth.wallets.thisSession")}</span>
                    ) : w.configured ? (
                      <span className="shrink-0 text-right text-xs text-muted-foreground sm:w-28">{t("auth.wallets.setInConfig")}</span>
                    ) : (
                      <Button type="button" variant="ghost" size="sm" className="shrink-0 sm:w-28" onClick={() => setConfirming(w)}>
                        {t("auth.wallets.unlink")}
                      </Button>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-col gap-4 border-t border-border/60 pt-4">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-medium">{t("auth.wallets.add")}</h3>
          <p className="text-xs text-muted-foreground">{t("auth.wallets.addHint")}</p>
        </div>
        <WalletPicker
          disabled={wallets.isPending}
          pendingId={link.isPending ? link.variables.id : null}
          onSelect={(wallet) => {
            unlink.reset();
            link.mutate(wallet, { onSuccess: () => toast.success(t("auth.wallets.linked")) });
          }}
        />
      </div>
      {error && <Notice role="alert" tone="danger" title={error.message} />}
    </div>
  );
}
