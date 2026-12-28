import { useRef, useState } from "react";
import { toast } from "sonner";
import type { AuthAdmin } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useSignInWallets, useUnlinkWallet } from "./sign-in-wallets";
import { VaultUsername } from "./auth-layout";
import { MasterPasswordDialog } from "./master-password-dialog";
import { WalletPicker } from "./wallet-picker";
import { useLinkWallet } from "./wallet-signin";

/** Wallets that can sign in, adding one and removing one. Both outlast this session, so the server asks for the master password. */
export function SignInWalletsPanel({ adding, onClose }: { adding: boolean; onClose: () => void }) {
  const t = useT();
  const wallets = useSignInWallets();
  const link = useLinkWallet();
  const unlink = useUnlinkWallet();
  const [confirming, setConfirming] = useState<AuthAdmin | null>(null);
  const [password, setPassword] = useState("");
  const passwordInput = useRef<HTMLInputElement>(null);
  const wrongPassword = link.error?.reason === "wrongPassword";
  const error = wrongPassword ? null : link.error;

  function close() {
    onClose();
    setPassword("");
    link.reset();
  }

  return (
    <div className="flex flex-col gap-1">
      {wallets.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("auth.wallets.loading")}>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : wallets.isError ? (
        <ErrorState error={wallets.error} onRetry={() => void wallets.refetch()} title={t("auth.wallets.loadError")} />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {wallets.data.map((w) => (
            <li key={`${w.kind}:${w.address}`} className="flex min-h-14 items-center gap-2 py-2 sm:gap-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted sm:size-9">
                <ChainIcon chain={w.kind === "evm" ? "ethereum" : "solana"} size={22} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-4">
                <span className="text-sm font-medium">{w.kind === "evm" ? "Ethereum" : "Solana"}</span>
                <div className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-mono text-xs text-muted-foreground sm:text-sm" title={w.address}>
                    {shortMiddle(w.address, 6, 4)}
                  </span>
                  <CopyButton
                    className="size-7 shrink-0"
                    value={w.address}
                    label={t("auth.wallets.copyAddress", { chain: w.kind === "evm" ? "Ethereum" : "Solana" })}
                  />
                </div>
              </div>
              {w.current ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-success">
                  <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  {t("auth.wallets.thisSession")}
                </span>
              ) : w.configured ? (
                <span className="max-w-24 text-right text-xs text-muted-foreground sm:max-w-none">{t("auth.wallets.setInConfig")}</span>
              ) : (
                <Button type="button" variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-danger" onClick={() => setConfirming(w)}>
                  {t("auth.wallets.unlink")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <section aria-labelledby="link-title" className="flex flex-col gap-4 border-t border-border/60 py-4">
          <div className="flex flex-col gap-0.5">
            <h3 id="link-title" className="text-sm font-medium">
              {t("auth.wallets.add")}
            </h3>
            <p className="text-sm text-muted-foreground">{t("auth.wallets.addHint")}</p>
          </div>
          <Field data-invalid={wrongPassword || undefined}>
            <VaultUsername />
            <FieldLabel htmlFor="link-password">{t("auth.vault.masterPassword")}</FieldLabel>
            <Input
              id="link-password"
              name="password"
              ref={passwordInput}
              size="xl"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (link.isError) link.reset();
              }}
              aria-invalid={wrongPassword || undefined}
              aria-describedby="link-password-note"
            />
            <div id="link-password-note" aria-live="polite">
              {wrongPassword && <FieldError>{link.error?.message}</FieldError>}
            </div>
          </Field>
          <WalletPicker
            disabled={wallets.isPending || !password}
            pendingId={link.isPending ? link.variables.wallet.id : null}
            onSelect={(wallet) => {
              link.mutate(
                { wallet, password },
                {
                  onSuccess: () => {
                    close();
                    toast.success(t("auth.wallets.linked"));
                  },
                  onError: (err) => {
                    if (err.reason !== "wrongPassword") return;
                    passwordInput.current?.focus();
                    passwordInput.current?.select();
                  },
                },
              );
            }}
          />
          <Button type="button" variant="ghost" size="xl" className="self-start" disabled={link.isPending} onClick={close}>
            {t("common.cancel")}
          </Button>
        </section>
      )}
      <MasterPasswordDialog
        open={confirming !== null}
        title={t("auth.wallets.unlinkTitle", { address: confirming ? shortMiddle(confirming.address, 6, 4) : "" })}
        description={t("auth.wallets.unlinkDesc")}
        action={t("auth.wallets.unlink")}
        destructive
        onConfirm={async (password) => {
          if (!confirming) return;
          await unlink.mutateAsync({ wallet: confirming, password });
          toast.success(t("auth.wallets.unlinked"));
        }}
        onClose={() => setConfirming(null)}
      />
      {error && <Notice role="alert" tone="danger" title={error.message} />}
    </div>
  );
}
