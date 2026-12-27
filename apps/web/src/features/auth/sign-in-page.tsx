import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRightIcon, BanIcon, BellRingIcon, TriangleAlertIcon, UserRoundXIcon, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { CodeField } from "@/components/common/code-field";
import { CommandLine } from "@/components/common/command-line";
import { formatCode, SETUP_CODE, typedCode } from "@/lib/code-entry";
import { useT, type MessageKey } from "@/lib/i18n";
import { AuthLayout, Disclosure, QuietShell } from "./auth-layout";
import { signInMood } from "./auth-mood";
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
      mood={signInMood(ended ? "rest" : "hello", signIn.isPending, signIn.error?.reason)}
      refused={signIn.error?.reason === "notOwner"}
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

/** The last character is seen in its cell before the next step. */
const SEEN_MS = 280;

function FirstSignIn() {
  const t = useT();
  const [code, setCode] = useState(() => typedCode(setupCodeFromHash(window.location.hash) ?? "", SETUP_CODE));
  const [step, setStep] = useState<"code" | "wallet">(code ? "wallet" : "code");
  // It greets on the very first screen, and only once.
  const [greets, setGreets] = useState(true);
  const [tried, setTried] = useState(false);
  const [going, setGoing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const signIn = useWalletSignIn();
  const failure = signIn.error?.reason;
  const wrongCode = failure === "wrongCode";
  const looksOff = tried && !looksLikeSetupCode(code);

  // The link's code is taken once and removed from the address bar; the link may also be pasted into an open panel.
  useEffect(() => {
    const take = () => {
      const linked = setupCodeFromHash(window.location.hash);
      if (!linked) return;
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      setCode(typedCode(linked, SETUP_CODE));
      setStep("wallet");
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);

  function show(next: "code" | "wallet") {
    setGoing(false);
    setGreets(false);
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
    <QuietShell width="md" setup mood={signInMood(greets ? "hello" : "rest", signIn.isPending, failure)} refused={wrongCode || failure === "notOwner"}>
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
              <CodeField
                id="setup-code"
                format={SETUP_CODE}
                label={t("auth.signIn.setupCode")}
                value={code}
                onChange={(next) => {
                  setCode(next);
                  setTried(false);
                  if (signIn.isError) signIn.reset();
                }}
                status={wrongCode || looksOff ? "error" : "idle"}
                problem={wrongCode ? signIn.error?.message : t("auth.signIn.setupCodeLooksOff")}
                onComplete={() => {
                  setGoing(true);
                  setTimeout(() => show("wallet"), SEEN_MS);
                }}
                autoFocus
                inputRef={input}
              />
              {/* Only for a full code that was here already: after a refusal, or to change one character. */}
              {looksLikeSetupCode(code) && !going && (
                <Button type="submit" size="2xl" className="w-full animate-in fade-in">
                  {t("common.continue")} <ArrowRightIcon data-icon="inline-end" />
                </Button>
              )}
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
                signIn.mutate({ wallet, setupCode: formatCode(code, SETUP_CODE) }, { onError: (err) => err.reason === "wrongCode" && show("code") })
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
