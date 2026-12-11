import { useEffect, useRef, useState } from "react";
import {
  BanIcon,
  BellRingIcon,
  ClipboardPasteIcon,
  KeyRoundIcon,
  ShieldCheckIcon,
  TerminalIcon,
  TriangleAlertIcon,
  UserRoundXIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { CopyButton } from "@/components/common/copy-button";
import { useT, type MessageKey } from "@/lib/i18n";
import { AuthLayout } from "./auth-layout";
import { RailStep } from "./rail-step";
import { useWalletScan } from "./wallet-discovery";
import { WalletPicker } from "./wallet-picker";
import { useWalletSignIn, type SignInFailure } from "./wallet-signin";

/** The container name from docker-compose.yml. Printed once at start, so plain `docker logs` finds the code. */
const LOG_COMMAND = "docker logs diversify";
/** Three groups of four hex characters. Only used for a soft hint: the server decides what is valid. */
const CODE_SHAPE = /^[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}$/i;

const FAILURES: Record<Exclude<SignInFailure, "wrongCode">, { icon: LucideIcon; variant: "warning" | "info" | "danger"; title: MessageKey }> = {
  rejected: { icon: BanIcon, variant: "warning", title: "auth.signIn.errorTitle.rejected" },
  pending: { icon: BellRingIcon, variant: "info", title: "auth.signIn.errorTitle.pending" },
  noAccount: { icon: UserRoundXIcon, variant: "warning", title: "auth.signIn.errorTitle.noAccount" },
  notOwner: { icon: TriangleAlertIcon, variant: "danger", title: "auth.signIn.errorTitle.notOwner" },
  generic: { icon: TriangleAlertIcon, variant: "danger", title: "auth.signIn.errorTitle.generic" },
};

function CommandLine({ command }: { command: string }) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/50 py-1 pr-1 pl-3 font-mono text-sm">
      <span className="text-muted-foreground select-none" aria-hidden="true">
        $
      </span>
      <code className="min-w-0 flex-1 truncate">{command}</code>
      <CopyButton value={command} label={t("auth.signIn.copyCommand")} />
    </div>
  );
}

export function SignInPage({ setupRequired }: { setupRequired: boolean }) {
  const t = useT();
  const [setupCode, setSetupCode] = useState("");
  const [touched, setTouched] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const signIn = useWalletSignIn();
  const { wallets: installed } = useWalletScan();
  const code = setupCode.trim();
  const blocked = setupRequired && code.length === 0;
  const failure = signIn.error?.reason;
  const wrongCode = failure === "wrongCode";
  const looksOff = setupRequired && touched && code.length > 0 && !CODE_SHAPE.test(code);
  const pendingId = signIn.isPending ? (signIn.variables?.wallet.id ?? null) : null;

  // The wallet already signed by the time the server refuses the code, so take the owner straight back to the field.
  useEffect(() => {
    if (wrongCode) codeInput.current?.focus();
  }, [wrongCode]);

  const shown = failure && failure !== "wrongCode" ? FAILURES[failure] : null;
  const wallets = (
    <div className="flex flex-col gap-4">
      {installed.length > 0 && <p className="text-xs text-pretty text-muted-foreground">{blocked ? t("auth.signIn.enterCode") : t("auth.signIn.signHint")}</p>}
      <WalletPicker
        pendingId={pendingId}
        disabled={blocked}
        onSelect={(wallet) => signIn.mutate({ wallet, ...(setupRequired && code && { setupCode: code }) })}
      />
      {shown && (
        <Alert variant={shown.variant} aria-live="assertive">
          <shown.icon />
          <AlertTitle>{t(shown.title)}</AlertTitle>
          <AlertDescription>{signIn.error?.message}</AlertDescription>
        </Alert>
      )}
    </div>
  );

  return (
    <AuthLayout
      icon={setupRequired ? ShieldCheckIcon : WalletIcon}
      title={setupRequired ? t("auth.signIn.setupTitle") : t("auth.signIn.title")}
      description={setupRequired ? t("auth.signIn.setupDesc") : t("auth.signIn.desc")}
    >
      {setupRequired ? (
        <>
          <ol aria-label={t("auth.signIn.setupSteps")} className="flex flex-col">
            <RailStep n={1} icon={TerminalIcon} title={t("auth.signIn.stepFind")}>
              <CommandLine command={LOG_COMMAND} />
              <p className="text-xs text-muted-foreground">{t("auth.signIn.stepFindHint")}</p>
            </RailStep>
            <RailStep n={2} icon={ClipboardPasteIcon} title={t("auth.signIn.stepPaste")}>
              <Field data-invalid={wrongCode || undefined}>
                <FieldLabel htmlFor="setup-code" className="sr-only">
                  {t("auth.signIn.setupCode")}
                </FieldLabel>
                <InputGroup className="h-10">
                  <InputGroupAddon>
                    <KeyRoundIcon aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="setup-code"
                    ref={codeInput}
                    value={setupCode}
                    onChange={(e) => {
                      setSetupCode(e.target.value);
                      if (signIn.isError) signIn.reset();
                    }}
                    onBlur={() => setTouched(true)}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="h-full font-mono tracking-wide uppercase placeholder:normal-case"
                    placeholder={t("auth.signIn.setupCodePlaceholder")}
                    aria-invalid={wrongCode}
                    aria-describedby={wrongCode ? "setup-code-error" : looksOff ? "setup-code-hint" : undefined}
                  />
                </InputGroup>
                {wrongCode && <FieldError id="setup-code-error">{signIn.error?.message}</FieldError>}
                {looksOff && !wrongCode && <FieldDescription id="setup-code-hint">{t("auth.signIn.setupCodeLooksOff")}</FieldDescription>}
              </Field>
            </RailStep>
            <RailStep n={3} icon={WalletIcon} title={t("auth.signIn.stepSign")} last>
              {wallets}
            </RailStep>
          </ol>
          <p className="text-xs text-muted-foreground">{t("auth.signIn.afterSignIn")}</p>
        </>
      ) : (
        <>
          {wallets}
          <p className="text-xs text-muted-foreground">{t("auth.signIn.ownerHint")}</p>
        </>
      )}
    </AuthLayout>
  );
}
