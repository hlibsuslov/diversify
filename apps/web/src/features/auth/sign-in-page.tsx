import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRightIcon, BanIcon, BellRingIcon, KeyRoundIcon, TriangleAlertIcon, UserRoundXIcon, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton } from "@/components/common/copy-button";
import { useT, type MessageKey } from "@/lib/i18n";
import { AuthLayout, Disclosure, QuietShell } from "./auth-layout";
import { preferredWallet } from "./last-wallet";
import { looksLikeSetupCode, setupCodeFromHash } from "./setup-code";
import { SetupHeading, SetupProgress } from "./setup-steps";
import { useWalletScan, type DiscoveredWallet } from "./wallet-discovery";
import { WalletLogo } from "./wallet-logo";
import { WalletPicker } from "./wallet-picker";
import { useWalletSignIn, type SignInFailure } from "./wallet-signin";

/** The container name from docker-compose.yml. Printed once at start, so plain `docker logs` finds the code. */
const LOG_COMMAND = "docker logs diversify";
/** Clears the owner wallets only (docs/SETUP.ru.md); the restart prints a new setup code. */
const RESET_COMMAND = "docker exec diversify node apps/server/src/cli.ts reset-owner && docker restart diversify";

const FAILURES: Record<
  Exclude<SignInFailure, "wrongCode" | "wrongPassword">,
  { icon: LucideIcon; variant: "warning" | "info" | "danger"; title: MessageKey }
> = {
  rejected: { icon: BanIcon, variant: "warning", title: "auth.signIn.errorTitle.rejected" },
  pending: { icon: BellRingIcon, variant: "info", title: "auth.signIn.errorTitle.pending" },
  noAccount: { icon: UserRoundXIcon, variant: "warning", title: "auth.signIn.errorTitle.noAccount" },
  notOwner: { icon: TriangleAlertIcon, variant: "danger", title: "auth.signIn.errorTitle.notOwner" },
  generic: { icon: TriangleAlertIcon, variant: "danger", title: "auth.signIn.errorTitle.generic" },
};

type SignIn = ReturnType<typeof useWalletSignIn>;

function CommandLine({ command }: { command: string }) {
  const t = useT();
  return (
    <div className="flex h-control-form w-full items-center gap-2 rounded-lg border pl-3 text-left font-mono text-sm">
      <span className="text-muted-foreground select-none" aria-hidden="true">
        $
      </span>
      <code className="min-w-0 flex-1 truncate" translate="no">
        {command}
      </code>
      <CopyButton value={command} label={t("auth.signIn.copyCommand")} className="size-control-form" />
    </div>
  );
}

/** One wallet as the main action when it is clear which one; the full list otherwise, or on request. */
function WalletChoice({ signIn, onSelect }: { signIn: SignIn; onSelect: (wallet: DiscoveredWallet) => void }) {
  const t = useT();
  const { wallets, scanning } = useWalletScan();
  const [showAll, setShowAll] = useState(false);
  const preferred = showAll ? null : preferredWallet(wallets, scanning);
  const failure = signIn.error?.reason;
  const shown = failure && failure !== "wrongCode" && failure !== "wrongPassword" ? FAILURES[failure] : null;

  let choice: ReactNode;
  if (preferred) {
    const name = preferred.name ?? t(preferred.kind === "evm" ? "auth.picker.browserWallet" : "auth.picker.solanaWallet");
    choice = (
      <div className="flex flex-col gap-2">
        <Button type="button" size="2xl" className="w-full min-w-0" disabled={signIn.isPending} onClick={() => onSelect(preferred)}>
          {signIn.isPending ? <Spinner data-icon="inline-start" /> : <WalletLogo name={preferred.name} icon={preferred.icon} size={24} />}
          <span className="truncate" aria-live="polite">
            {t(signIn.isPending ? "auth.signIn.confirmIn" : "auth.signIn.with", { wallet: name })}
          </span>
        </Button>
        <Button type="button" variant="ghost" size="xl" className="w-full text-muted-foreground" disabled={signIn.isPending} onClick={() => setShowAll(true)}>
          {t("auth.signIn.otherWallet")}
        </Button>
      </div>
    );
  } else if (scanning && !showAll) {
    // Not the list yet: with one wallet it would turn into a single button a moment later.
    choice = (
      <div role="status" aria-label={t("auth.picker.scanning")}>
        <Skeleton className="h-control-prominent w-full rounded-xl" />
      </div>
    );
  } else {
    choice = <WalletPicker openInApp pendingId={signIn.isPending ? signIn.variables.wallet.id : null} onSelect={onSelect} />;
  }
  return (
    <div className="flex flex-col gap-4">
      {choice}
      {shown && (
        <Alert variant={shown.variant} icon={<shown.icon />}>
          <AlertTitle>{t(shown.title)}</AlertTitle>
          <AlertDescription>{signIn.error?.message}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** The panel on an empty server asks for the setup code first; afterwards an owner wallet signs in. `ended`: a session just ran out. */
export function SignInPage({ setupRequired, ended }: { setupRequired: boolean; ended: boolean }) {
  return setupRequired ? <FirstSignIn /> : <ReturningSignIn ended={ended} />;
}

function ReturningSignIn({ ended }: { ended: boolean }) {
  const t = useT();
  const signIn = useWalletSignIn();
  return (
    <AuthLayout
      width="sm"
      title={ended ? t("auth.signIn.endedTitle") : t("auth.signIn.title")}
      description={ended ? t("auth.signIn.endedDesc") : t("auth.signIn.desc")}
    >
      <WalletChoice signIn={signIn} onSelect={(wallet) => signIn.mutate({ wallet })} />
      <Disclosure label={t("auth.signIn.help")}>
        <p>{t("auth.signIn.helpOther")}</p>
        <p>{t("auth.signIn.helpReset")}</p>
        <CommandLine command={RESET_COMMAND} />
      </Disclosure>
    </AuthLayout>
  );
}

function FirstSignIn() {
  const t = useT();
  const [code, setCode] = useState(() => setupCodeFromHash(window.location.hash) ?? "");
  const [step, setStep] = useState<"code" | "wallet">(code ? "wallet" : "code");
  const [tried, setTried] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const signIn = useWalletSignIn();
  const wrongCode = signIn.error?.reason === "wrongCode";
  const looksOff = tried && !looksLikeSetupCode(code);

  // The link's code is taken once and removed from the address bar; the link may also be pasted into an open panel.
  useEffect(() => {
    const take = () => {
      const linked = setupCodeFromHash(window.location.hash);
      if (!linked) return;
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      setCode(linked);
      setStep("wallet");
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);

  function show(next: "code" | "wallet") {
    setStep(next);
    // After the new step is on the page: to its field, or to the step itself so it is announced.
    requestAnimationFrame(() => (next === "code" ? input : region).current?.focus({ preventScroll: true }));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (looksLikeSetupCode(code)) show("wallet");
    else input.current?.focus();
  }

  return (
    <QuietShell width="md">
      <SetupProgress step={step} />
      <div key={step} ref={region} tabIndex={-1} className="flex flex-col gap-7 outline-none">
        {step === "code" ? (
          <>
            <SetupHeading step="code" title={t("auth.signIn.setupTitle")}>
              {t("auth.signIn.setupDesc")}
            </SetupHeading>
            <form onSubmit={submit} noValidate className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                <CommandLine command={LOG_COMMAND} />
                <p className="text-sm text-muted-foreground">{t("auth.signIn.stepFindHint")}</p>
              </div>
              <Field data-invalid={wrongCode || looksOff || undefined} className="gap-1.5">
                <FieldLabel htmlFor="setup-code">{t("auth.signIn.setupCode")}</FieldLabel>
                <InputGroup className="h-control-prominent rounded-xl">
                  <InputGroupAddon>
                    <KeyRoundIcon aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="setup-code"
                    name="setup-code"
                    ref={input}
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      setTried(false);
                      if (signIn.isError) signIn.reset();
                    }}
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="h-full text-base font-mono tracking-wide uppercase placeholder:normal-case"
                    placeholder={t("auth.signIn.setupCodePlaceholder")}
                    aria-invalid={wrongCode || looksOff || undefined}
                    aria-describedby="setup-code-note"
                  />
                </InputGroup>
                <div id="setup-code-note" aria-live="polite">
                  {wrongCode ? (
                    <FieldError>{signIn.error?.message}</FieldError>
                  ) : (
                    looksOff && <FieldDescription className="text-destructive">{t("auth.signIn.setupCodeLooksOff")}</FieldDescription>
                  )}
                </div>
              </Field>
              <Button type="submit" size="2xl" className="w-full">
                {t("common.continue")} <ArrowRightIcon data-icon="inline-end" />
              </Button>
            </form>
          </>
        ) : (
          <>
            <SetupHeading step="wallet" title={t("auth.signIn.ownerTitle")}>
              {t("auth.signIn.ownerDesc")}
            </SetupHeading>
            <WalletChoice
              signIn={signIn}
              onSelect={(wallet) =>
                // The server checks the code with the signature, so a refused code leads back to its field.
                signIn.mutate({ wallet, setupCode: code.trim() }, { onError: (err) => err.reason === "wrongCode" && show("code") })
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="xl"
              className="self-center text-muted-foreground"
              disabled={signIn.isPending}
              onClick={() => show("code")}
            >
              {t("auth.signIn.changeCode")}
            </Button>
          </>
        )}
      </div>
    </QuietShell>
  );
}
