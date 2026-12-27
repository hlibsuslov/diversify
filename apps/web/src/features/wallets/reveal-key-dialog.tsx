import { useEffect, useRef, useState, type FormEvent } from "react";
import { EyeIcon, EyeOffIcon, TriangleAlertIcon } from "lucide-react";
import type { Wallet } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SecretHeader } from "@/components/common/secret-header";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton } from "@/components/common/copy-button";
import { useRevealWalletKey } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

const VISIBLE_SECONDS = 30;

export function RevealKeyDialog({ wallet, onClose }: { wallet: Wallet | null; onClose: () => void }) {
  return (
    <Dialog open={wallet !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">{wallet && <RevealForm key={wallet.id} wallet={wallet} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function RevealForm({ wallet, onClose }: { wallet: Wallet; onClose: () => void }) {
  const t = useT();
  const reveal = useRevealWalletKey();
  const [password, setPassword] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);

  // The key lives only in this component's state and disappears after 30 seconds or when the dialog closes.
  useEffect(() => () => clearInterval(timer.current), []);

  function show(key: string) {
    setSecret(key);
    setSecondsLeft(VISIBLE_SECONDS);
    clearInterval(timer.current);
    timer.current = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          clearInterval(timer.current);
          setSecret(null);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    try {
      const result = await reveal.mutateAsync({ id: wallet.id, password });
      setPassword("");
      show(result.privateKey);
    } catch {
      // The error is rendered below from reveal.error.
    }
  }

  return (
    <>
      <SecretHeader typed={password !== "" || secret !== null} error={reveal.error} small title={t("wallets.reveal.title")}>
        {t(wallet.keySource === "seed" ? "wallets.reveal.fromPhrase" : "wallets.reveal.standalone", { label: wallet.label })}
      </SecretHeader>
      <Alert variant="warning" icon={<TriangleAlertIcon />}>
        <AlertDescription>{t("wallets.reveal.warning", { seconds: VISIBLE_SECONDS })}</AlertDescription>
      </Alert>
      {secret ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1 rounded-md border bg-muted px-3 py-2">
            <code className="min-w-0 flex-1 font-mono text-xs break-all select-all" aria-label={t("wallets.reveal.keyLabel")}>
              {secret}
            </code>
            <CopyButton value={secret} label={t("wallets.reveal.copyKey")} />
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="tabular-nums" role="timer">
              {t("wallets.reveal.hidesIn", { seconds: secondsLeft })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                clearInterval(timer.current);
                setSecret(null);
              }}
            >
              <EyeOffIcon data-icon="inline-start" />
              {t("wallets.reveal.hideNow")}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <Field data-invalid={reveal.isError || undefined}>
            <FieldLabel htmlFor="reveal-password">{t("auth.vault.masterPassword")}</FieldLabel>
            <Input
              id="reveal-password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={reveal.isError}
            />
            {reveal.isError && <FieldError>{reveal.error.message}</FieldError>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!password || reveal.isPending}>
              {reveal.isPending ? <Spinner data-icon="inline-start" /> : <EyeIcon data-icon="inline-start" />}
              {t("wallets.reveal.show")}
            </Button>
          </DialogFooter>
        </form>
      )}
      {secret && (
        <DialogFooter>
          <Button onClick={onClose}>{t("common.done")}</Button>
        </DialogFooter>
      )}
    </>
  );
}
