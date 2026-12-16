import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUpRightIcon, CircleAlertIcon, EyeIcon, EyeOffIcon, FingerprintIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { passkeysSupported, usePasskeys, useUnlockWithPasskey } from "@/features/wallets/security/passkeys";
import { useOverview } from "@/hooks/use-overview";
import { useVaultSetup } from "@/hooks/use-vault";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { QuietShell } from "./auth-layout";

/** What to do when the password is gone: there is no reset, so this says what can bring the wallets back. */
const RECOVERY_GUIDE = "https://github.com/hlibsuslov/diversify/blob/main/docs/RECOVERY.md";

/** Seconds left of a pause after the server said "too many attempts" (HTTP 429); 0 when there is none. */
function useCooldown(error: Error | null, seconds = 15): number {
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (error instanceof ApiError && error.status === 429) setUntil(Date.now() + seconds * 1000);
  }, [error, seconds]);
  useEffect(() => {
    if (until <= Date.now()) return;
    const id = setInterval(() => {
      tick((n) => n + 1);
      if (Date.now() >= until) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [until]);
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

/**
 * One faint line: what is on hold while the keys are sealed. Only live buys wait for a signature (paper buys go on), so
 * the line shows in live mode only, once the overview has answered.
 */
function PausedNote() {
  const t = useT();
  const { data } = useOverview();
  if (data?.tradingMode !== "live") return null;
  const queued = data.counts.inFlight + data.counts.held;
  return (
    <p className="text-center text-xs text-muted-foreground">
      {t("auth.vault.statusPaused")}
      {queued > 0 && <> · {t.plural("auth.vault.statusQueued", queued)}</>}
    </p>
  );
}

/** "Forgot password?": no reset exists, so the honest answer is a short note and the way back through a backup. */
function ForgotPassword() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-center gap-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="forgot-note"
        onClick={() => setOpen((v) => !v)}
        className="rounded-md px-2 py-1.5 text-sm text-muted-foreground underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:bg-accent focus-visible:text-foreground"
      >
        {t("auth.vault.forgot")}
      </button>
      <div
        id="forgot-note"
        hidden={!open}
        className="flex flex-col items-center gap-2 text-center text-sm text-balance text-muted-foreground motion-safe:animate-in motion-safe:fade-in"
      >
        <p>{t("auth.vault.forgotNote")}</p>
        <a
          href={RECOVERY_GUIDE}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:bg-accent"
        >
          {t("auth.vault.recoveryGuide")}
          <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{t("auth.picker.newTab")}</span>
        </a>
      </div>
    </div>
  );
}

/**
 * The screen after a restart: the keys stay sealed until the owner unlocks. A mark, one title, the password (focused,
 * Enter submits) and one button; a passkey is a quiet second way in. Messages appear in one reserved line under the
 * field, so the button never moves.
 */
export function UnlockVault() {
  const t = useT();
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [caps, setCaps] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const unlock = useVaultSetup("unlock");
  const supported = passkeysSupported();
  const passkeys = usePasskeys(supported);
  const withPasskey = useUnlockWithPasskey();
  const canUsePasskey = supported && (passkeys.data ?? []).some((p) => p.usableHere);
  const wait = useCooldown(unlock.error);
  const opened = unlock.isSuccess || withPasskey.isSuccess;
  const busy = unlock.isPending || withPasskey.isPending || opened;

  const failure = unlock.error;
  const wrong = failure instanceof ApiError && failure.status === 401;
  const limited = wait > 0 || (failure instanceof ApiError && failure.status === 429);
  const other = failure && !wrong && !limited ? failure : null;
  const problem = wrong ? t("auth.vault.wrongPassword") : limited ? t("auth.vault.tooManyAttempts") : (other?.message ?? null);

  // After a wrong password the field gets the focus back with its text selected, so the next try replaces it.
  useEffect(() => {
    if (unlock.isError) {
      field.current?.focus();
      field.current?.select();
    }
  }, [unlock.isError]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || wait > 0) return;
    if (!password) field.current?.focus();
    else unlock.mutate(password);
  }

  function watchCaps(e: KeyboardEvent<HTMLInputElement>) {
    setCaps(e.getModifierState("CapsLock"));
  }

  return (
    <QuietShell footer={<PausedNote />}>
      <h1 className="text-center text-2xl leading-tight font-semibold tracking-tight text-balance">{t("auth.vault.unlockTitle")}</h1>

      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <form onSubmit={submit} noValidate className="flex flex-col gap-1.5">
            <label htmlFor="unlock-password" className="sr-only">
              {t("auth.vault.masterPassword")}
            </label>
            <InputGroup className="h-control-prominent rounded-xl">
              <InputGroupInput
                ref={field}
                id="unlock-password"
                type={reveal ? "text" : "password"}
                autoComplete="current-password"
                autoFocus
                spellCheck={false}
                autoCapitalize="off"
                placeholder={t("auth.vault.masterPassword")}
                value={password}
                readOnly={busy}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (unlock.isError) unlock.reset();
                }}
                onKeyDown={watchCaps}
                onKeyUp={watchCaps}
                onBlur={() => setCaps(false)}
                aria-invalid={wrong || undefined}
                aria-describedby="unlock-note"
                className="h-full px-3.5 text-base"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-sm" aria-label={t("auth.vault.showPassword")} aria-pressed={reveal} onClick={() => setReveal((v) => !v)}>
                  {reveal ? <EyeOffIcon /> : <EyeIcon />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>

            <div id="unlock-note" aria-live="polite" className="min-h-5 text-[0.8125rem] leading-5">
              {problem ? (
                <p className="flex items-start gap-1.5 text-destructive motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1">
                  <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {problem}
                </p>
              ) : caps ? (
                <p className="flex items-start gap-1.5 text-warning">
                  <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {t("auth.vault.capsLock")}
                </p>
              ) : null}
            </div>

            <Button type="submit" size="2xl" className={cn("w-full", opened && "disabled:opacity-100")} disabled={busy || wait > 0}>
              {unlock.isPending ? <Spinner data-icon="inline-start" /> : null}
              {opened
                ? t("auth.vault.unlocked")
                : wait > 0
                  ? t("auth.vault.retryIn", { seconds: wait })
                  : unlock.isPending
                    ? t("auth.vault.unlocking")
                    : t("auth.vault.unlock")}
            </Button>
          </form>

          {canUsePasskey && (
            <div className="flex flex-col gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="2xl"
                className="w-full text-muted-foreground hover:text-foreground"
                disabled={busy}
                onClick={() => withPasskey.mutate()}
              >
                {withPasskey.isPending ? <Spinner data-icon="inline-start" /> : <FingerprintIcon data-icon="inline-start" />}
                {t("security.passkeys.unlock")}
              </Button>
              {withPasskey.isError && (
                <p role="alert" className="flex items-start justify-center gap-1.5 text-center text-[0.8125rem] leading-5 text-destructive">
                  <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {withPasskey.error.message}
                </p>
              )}
            </div>
          )}
        </div>

        <ForgotPassword />
      </div>
    </QuietShell>
  );
}
