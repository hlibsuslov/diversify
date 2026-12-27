import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowRightIcon, ArrowUpRightIcon, WalletIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { useSession } from "@/hooks/use-session";
import { OPENED_MS, useCreateSeed, useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { SeedFlow } from "@/features/wallets/security/seed-flow";
import { QuietShell } from "./auth-layout";
import { CreatePasswordForm } from "./create-password-form";
import { getSetupFlag, setSetupFlag } from "./setup-flag";
import { SetupHeading, SetupProgress } from "./setup-steps";

/** Docker upgrades from 0.2.x mount a new, empty volume unless the old data is brought along: what to do then. */
const UPGRADE_GUIDE = "https://github.com/hlibsuslov/diversify/blob/main/UPGRADING.md";

/**
 * First-run setup, and again whenever there is no recovery phrase yet. Open state is decided once, on mount, so it keeps going
 * after the phrase exists. Everything it shows is derived from server state. Only what the panel cannot work without is asked:
 * destinations and own connections are offered where they are used (Home's checklist, the strategy window, Settings).
 */
export function SetupGate({ children }: { children: ReactNode }) {
  const vault = useVault();
  const [open, setOpen] = useState(() => !vault.data?.initialized || (!vault.data.hasSeed && !getSetupFlag("later")));
  if (!open) return <>{children}</>;
  return (
    <SetupFlow
      onDone={() => setOpen(false)}
      onLater={() => {
        setSetupFlag("later");
        setOpen(false);
      }}
    />
  );
}

function SetupFlow({ onDone, onLater }: { onDone: () => void; onLater: () => void }) {
  const t = useT();
  const vault = useVault();
  const session = useSession();
  const withWallet = session.data?.authMode === "wallet";
  // Creating the vault is what finishes the password step, so the stepper follows the server rather than a button.
  const step = vault.data?.initialized ? "phrase" : "password";
  const [flow, setFlow] = useState<PhraseFlow | null>(null);
  const [password, setPassword] = useState({ typed: false, shown: false, opening: false });
  const secret = step === "password" ? password : { typed: flow !== null, shown: false, opening: false };
  const backedUp = step === "phrase" && !flow && vault.data?.seedBackedUp === true;

  // Each step is announced by moving focus to it, except the first one, where the password field keeps the autofocus.
  // Comparing with the step already shown (not a "first render" flag) also holds under StrictMode's doubled effects.
  const region = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    region.current?.focus({ preventScroll: true });
  }, [step]);

  return (
    <QuietShell width="md" setup cover={{ touched: true, ...secret, wrong: false, opened: backedUp }}>
      <SetupProgress step={step} withWallet={withWallet} />
      <div
        key={step}
        ref={region}
        tabIndex={-1}
        role="group"
        aria-label={t(step === "phrase" ? "auth.setup.stepPhrase" : "auth.setup.stepPassword")}
        className="flex flex-col gap-7 outline-none"
      >
        {step === "password" ? (
          <PasswordStep withWallet={withWallet} onSecret={setPassword} />
        ) : (
          <PhraseStep withWallet={withWallet} flow={flow} setFlow={setFlow} onDone={onDone} onLater={onLater} />
        )}
      </div>
    </QuietShell>
  );
}

function PasswordStep({ withWallet, onSecret }: { withWallet: boolean } & ComponentProps<typeof CreatePasswordForm>) {
  const t = useT();
  return (
    <>
      <SetupHeading step="password" withWallet={withWallet} title={t("auth.vault.createTitle")}>
        {t("auth.vault.createDesc")}
      </SetupHeading>
      <CreatePasswordForm onSecret={onSecret} />
      <p className="text-center text-sm text-balance text-muted-foreground">
        {t("auth.setup.upgradeNote")}{" "}
        <a
          href={UPGRADE_GUIDE}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:bg-accent"
        >
          {t("auth.setup.upgradeGuide")}
          <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{t("auth.picker.newTab")}</span>
        </a>
      </p>
    </>
  );
}

type PhraseFlow = { mode: "create" | "import" | "backup"; phrase?: string };

function PhraseStep({
  withWallet,
  flow,
  setFlow,
  onDone,
  onLater,
}: {
  withWallet: boolean;
  /** What is being done with the words; null at the choice. */
  flow: PhraseFlow | null;
  setFlow: (flow: PhraseFlow | null) => void;
  onDone: () => void;
  onLater: () => void;
}) {
  const t = useT();
  const vault = useVault();
  const create = useCreateSeed();
  const v = vault.data;

  if (flow) {
    // The step says for a moment that the phrase is backed up, then the app opens.
    const backedUp = () => {
      setFlow(null);
      setTimeout(onDone, OPENED_MS);
    };
    return <SeedFlow {...flow} inline onClose={() => setFlow(null)} onBackedUp={backedUp} onLater={onDone} />;
  }

  // Left halfway (a reload, or Back from the words): the phrase exists on the server, its backup is what is missing.
  if (v?.hasSeed) {
    return (
      <>
        <SetupHeading step="phrase" withWallet={withWallet} title={t("auth.setup.phraseTitle")}>
          {v.seedBackedUp ? t("auth.setup.phraseBackedUp") : t("auth.setup.phraseNotBackedUp")}
        </SetupHeading>
        <div className="flex flex-col gap-2">
          {!v.seedBackedUp && (
            <Button size="2xl" className="w-full" onClick={() => setFlow({ mode: "backup" })}>
              {t("auth.setup.backUpNow")}
            </Button>
          )}
          <Button variant={v.seedBackedUp ? "default" : "ghost"} size="2xl" className="w-full" onClick={onDone}>
            {t("auth.setup.goHome")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <SetupHeading step="phrase" withWallet={withWallet} title={t("auth.setup.phraseTitle")}>
        {t("auth.setup.phraseIntro")}
      </SetupHeading>
      <div className="flex flex-col gap-2">
        <Button
          size="2xl"
          className="w-full"
          loading={create.isPending}
          onClick={() =>
            create.mutate(
              { mode: "generate", words: 24 },
              {
                onSuccess: ({ mnemonic }) => {
                  setFlow({ mode: "create", phrase: mnemonic });
                  // The words stay in the flow's state only, not in the mutation's.
                  create.reset();
                },
              },
            )
          }
        >
          {t("auth.setup.createPhrase")} <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <Button variant="outline" size="2xl" className="w-full" disabled={create.isPending} onClick={() => setFlow({ mode: "import" })}>
          {t("auth.setup.havePhrase")}
        </Button>
        {create.isError && <FieldError role="alert">{create.error.message}</FieldError>}
      </div>
      {withWallet && (
        <p className="flex items-start gap-2.5 text-sm text-muted-foreground">
          <WalletIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t("auth.setup.signInOnly")}</span>
        </p>
      )}
      <Button variant="ghost" size="xl" className="self-center text-muted-foreground" disabled={create.isPending} onClick={onLater}>
        {t("auth.setup.later")}
      </Button>
    </>
  );
}
