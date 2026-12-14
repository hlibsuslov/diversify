import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  ArrowDownToLineIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  ClipboardPasteIcon,
  InfoIcon,
  KeyRoundIcon,
  ListPlusIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { ErrorState } from "@/components/common/states";
import { useAddressBook } from "@/hooks/use-address-book";
import { useOverview } from "@/hooks/use-overview";
import { useProviders } from "@/hooks/use-providers";
import { useSession } from "@/hooks/use-session";
import { useVault } from "@/hooks/use-vault";
import { MAINNET_KEYS, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ConnectionsPanel } from "@/features/settings/connections-panel";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { SeedFlow } from "@/features/wallets/security/seed-flow";
import { QuietShell } from "./auth-layout";
import { CreatePasswordForm } from "./create-password-form";
import { RailStep } from "./rail-step";
import { getSetupFlag, setSetupFlag } from "./setup-flag";

/** Docker upgrades from 0.2.x mount a new, empty volume unless the old data is brought along: what to do then. */
const UPGRADE_GUIDE = "https://github.com/hlibsuslov/diversify/blob/main/UPGRADING.md";

type StepId = "password" | "phrase" | "destinations" | "connections" | "done";
/** One path: password, bot wallets, where bought assets go, your own RPC endpoints and keys, done. Sign-in wallets are managed from the account menu. */
const STEPS: StepId[] = ["password", "phrase", "destinations", "connections", "done"];
const LABELS: Record<StepId, MessageKey> = {
  password: "auth.setup.stepPassword",
  phrase: "auth.setup.stepPhrase",
  destinations: "auth.setup.stepDestinations",
  connections: "auth.setup.stepConnections",
  done: "auth.setup.stepDone",
};

/**
 * First-run setup, and again whenever there is no recovery phrase yet. Open state is decided once, on mount,
 * so the stepper keeps going after the phrase exists. Everything it shows is derived from server state.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  const vault = useVault();
  const [open, setOpen] = useState(() => !vault.data?.initialized || (!vault.data.hasSeed && !getSetupFlag("later")));
  if (!open) return <>{children}</>;
  return (
    <SetupFlow
      onExit={() => setOpen(false)}
      onLater={() => {
        setSetupFlag("later");
        setOpen(false);
      }}
    />
  );
}

function SetupFlow({ onExit, onLater }: { onExit: () => void; onLater: () => void }) {
  const t = useT();
  const vault = useVault();
  const steps = STEPS;
  const [current, setCurrent] = useState<StepId>("password");
  // Creating the vault is what finishes step 1, so the stepper follows the server rather than a button.
  const step: StepId = current === "password" && vault.data?.initialized ? "phrase" : current;
  const index = steps.indexOf(step);
  const next = () => setCurrent(steps[Math.min(index + 1, steps.length - 1)] ?? "done");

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
    <QuietShell width="md">
      <StepHeader steps={steps} index={index} />
      <div key={step} ref={region} tabIndex={-1} role="group" aria-label={t(LABELS[step])} className="flex flex-col gap-7 outline-none">
        {step === "password" && <PasswordStep />}
        {step === "phrase" && <PhraseStep next={next} onLater={onLater} />}
        {step === "destinations" && <DestinationsStep next={next} />}
        {step === "connections" && <ConnectionsStep next={next} />}
        {step === "done" && <DoneStep onExit={onExit} />}
      </div>
    </QuietShell>
  );
}

/** One quiet segment per step, filled up to the current one. The step names are for screen readers; the heading names the step on screen. */
function StepHeader({ steps, index }: { steps: StepId[]; index: number }) {
  const t = useT();
  // On the last screen everything is finished, including the last step itself.
  const finished = steps[index] === "done";
  return (
    <ol className="mx-auto flex w-40 gap-1.5" aria-label={t("auth.setup.progress")}>
      {steps.map((id, i) => (
        <li
          key={id}
          aria-current={i === index ? "step" : undefined}
          className={cn("h-1 flex-1 rounded-full transition-colors duration-500", i <= index || finished ? "bg-primary" : "bg-border")}
        >
          <span className="sr-only">
            {t(LABELS[id])}
            {(i < index || finished) && t("auth.setup.stepDoneSr")}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Where we are ("Step 2 of 5"), what this step is, and why it is asked for. */
function Heading({ step, title, children }: { step: StepId; title: string; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2 text-center">
      <p className="sr-only">{t("auth.setup.stepOf", { n: STEPS.indexOf(step) + 1, total: STEPS.length })}</p>
      <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
      {children && <p className="text-sm text-balance text-muted-foreground">{children}</p>}
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{children}</div>;
}

// ---------- 1. Password ----------

function PasswordStep() {
  const t = useT();
  return (
    <>
      <Heading step="password" title={t("auth.vault.createTitle")}>
        {t("auth.vault.createDesc")}
      </Heading>
      <CreatePasswordForm />
      <p className="text-sm text-balance text-muted-foreground">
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

// ---------- 2. Bot wallets (recovery phrase) ----------

/** A choice that explains itself: title, one line, and where it leads. */
function Option({
  icon: Icon,
  title,
  description,
  badge,
  onClick,
}: {
  icon: typeof KeyRoundIcon;
  title: string;
  description: string;
  badge?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-3.5 rounded-xl border bg-card p-4 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-link">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {title}
          {badge}
        </span>
        <span className="text-sm text-muted-foreground">{description}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

function PhraseStep({ next, onLater }: { next: () => void; onLater: () => void }) {
  const t = useT();
  const vault = useVault();
  const session = useSession();
  const [mode, setMode] = useState<"create" | "import" | "backup" | null>(null);
  const v = vault.data;
  const wallet = session.data?.authMode === "wallet";

  if (mode) return <SeedFlow key={mode} mode={mode} inline onClose={() => setMode(null)} onBackedUp={next} onLater={next} />;

  if (v?.hasSeed) {
    return (
      <>
        <Heading step="phrase" title={t("auth.setup.phraseTitle")}>
          {v.seedBackedUp ? t("auth.setup.phraseBackedUp") : t("auth.setup.phraseNotBackedUp")}
        </Heading>
        <Actions>
          {!v.seedBackedUp && (
            <Button variant="outline" size="lg" className="h-10" onClick={() => setMode("backup")}>
              {t("auth.setup.backUpNow")}
            </Button>
          )}
          <Button size="lg" className="h-10" onClick={next}>
            {t("common.continue")} <ArrowRightIcon data-icon="inline-end" />
          </Button>
        </Actions>
      </>
    );
  }

  return (
    <>
      <Heading step="phrase" title={t("auth.setup.phraseTitle")}>
        {t("auth.setup.phraseIntro")}
      </Heading>
      <div className="flex flex-col gap-2.5">
        <Option
          icon={KeyRoundIcon}
          title={t("auth.setup.createPhrase")}
          description={t("auth.setup.createPhraseDesc")}
          badge={<Badge variant="info">{t("auth.setup.recommended")}</Badge>}
          onClick={() => setMode("create")}
        />
        <Option icon={ClipboardPasteIcon} title={t("auth.setup.havePhrase")} description={t("auth.setup.havePhraseDesc")} onClick={() => setMode("import")} />
      </div>
      {wallet && (
        <p className="flex items-start gap-2.5 text-sm text-muted-foreground">
          <WalletIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t("auth.setup.signInOnly")}</span>
        </p>
      )}
      <Button variant="ghost" className="self-center text-muted-foreground" onClick={onLater}>
        {t("auth.setup.later")}
      </Button>
    </>
  );
}

// ---------- 3. Destinations (optional) ----------

function DestinationsStep({ next }: { next: () => void }) {
  const t = useT();
  const overview = useOverview();
  const book = useAddressBook();
  const [adding, setAdding] = useState<ChainKey | null>(null);

  // The chains this server actually runs, mainnets first. Before it answers, the three mainnets would be a guess.
  const chains = useMemo<ChainKey[] | null>(() => {
    if (overview.isError) return MAINNET_KEYS;
    if (!overview.data) return null;
    const on = new Set(overview.data.chains.filter((c) => c.enabled && c.kind !== "mock").map((c) => c.key));
    return ORDERED_CHAIN_KEYS.filter((k) => on.has(k));
  }, [overview.data, overview.isError]);
  const entryFor = (chain: ChainKey) => book.data?.find((e) => e.chain === chain);
  const added = chains?.some((c) => entryFor(c)) ?? false;

  return (
    <>
      <Heading step="destinations" title={t("auth.setup.destinationsTitle")}>
        {t("auth.setup.destinationsDesc")}
      </Heading>
      {book.isError ? (
        <ErrorState error={book.error} onRetry={() => void book.refetch()} title={t("auth.setup.destinationsLoadError")} />
      ) : !chains || book.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("auth.setup.destinationsLoading")}>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {chains.map((chain) => {
            const entry = entryFor(chain);
            const name = CHAINS[chain].name.replace("BNB Smart Chain", "BNB Chain");
            return (
              <li key={chain} className="flex min-h-14 items-center gap-3 py-2">
                <ChainIcon chain={chain} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{name}</span>
                  {entry && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {entry.label} · <span className="font-mono">{shortMiddle(entry.address, 6, 4)}</span>
                    </span>
                  )}
                </span>
                {entry ? (
                  <span className="flex items-center gap-1 text-xs text-success">
                    <CheckIcon className="size-4" aria-hidden="true" /> {t("auth.setup.added")}
                  </span>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => setAdding(chain)} aria-label={t("auth.setup.addAria", { name })}>
                    {t("common.add")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Actions>
        <Button
          variant={added ? "default" : "outline"}
          size="lg"
          className="h-10"
          onClick={() => {
            if (!added) setSetupFlag("no-destinations");
            next();
          }}
        >
          {added ? t("common.continue") : t("common.skip")}
        </Button>
      </Actions>
      <AddDestinationDialog open={adding !== null} onOpenChange={(o) => !o && setAdding(null)} chain={adding ?? undefined} />
    </>
  );
}

// ---------- 4. Connections (optional) ----------

function ConnectionsStep({ next }: { next: () => void }) {
  const t = useT();
  const providers = useProviders();
  const saved = providers.data?.items.some((item) => item.source === "panel") ?? false;
  return (
    <>
      <Heading step="connections" title={t("auth.setup.connectionsTitle")}>
        {t("auth.setup.connectionsDesc")}
      </Heading>
      <ConnectionsPanel layout="step" />
      <Actions>
        <Button variant={saved ? "default" : "outline"} size="lg" className="h-10" onClick={next}>
          {saved ? t("common.continue") : t("common.skip")}
        </Button>
      </Actions>
    </>
  );
}

// ---------- 5. Done ----------

function Line({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 text-sm">
      {ok ? <CheckIcon className="size-4 text-success" aria-hidden="true" /> : <span className="mx-1.5 size-1.5 rounded-full bg-warning" aria-hidden="true" />}
      <span className={ok ? "text-foreground" : "text-muted-foreground"}>{children}</span>
    </li>
  );
}

function DoneStep({ onExit }: { onExit: () => void }) {
  const t = useT();
  const vault = useVault();
  const book = useAddressBook();
  const overview = useOverview();
  const destinations = book.data?.length ?? 0;
  const paper = overview.data?.tradingMode === "paper";
  // ?new=1 opens the strategy editor straight away. Without a recovery phrase the strategies page explains what is missing instead.
  const createTo = vault.data?.hasSeed ? "/strategies?new=1" : "/strategies";
  return (
    <>
      <Heading step="done" title={t("auth.setup.doneTitle")}>
        {t("auth.setup.doneWhy")}
      </Heading>
      <ul aria-label={t("auth.setup.doneSummary")} className="flex flex-col gap-2.5 rounded-xl border bg-card p-4">
        <Line ok>{t("auth.setup.donePassword")}</Line>
        <Line ok={Boolean(vault.data?.seedBackedUp)}>{vault.data?.seedBackedUp ? t("auth.setup.donePhrase") : t("auth.setup.donePhraseNoBackup")}</Line>
        <Line ok={destinations > 0}>{destinations > 0 ? t.plural("auth.setup.doneDestinations", destinations) : t("auth.setup.doneNoDestinations")}</Line>
      </ul>
      <section aria-labelledby="setup-next" className="flex flex-col gap-3">
        <h2 id="setup-next" className="text-sm font-semibold">
          {t("auth.setup.nextTitle")}
        </h2>
        <ol className="flex flex-col">
          <RailStep n={1} icon={ListPlusIcon} title={t("auth.setup.next1Title")}>
            <p className="-mt-1.5 text-sm text-muted-foreground">{t("auth.setup.next1Desc")}</p>
          </RailStep>
          <RailStep n={2} icon={ArrowDownToLineIcon} title={t("auth.setup.next2Title")}>
            <p className="-mt-1.5 text-sm text-muted-foreground">{t("auth.setup.next2Desc")}</p>
          </RailStep>
          <RailStep n={3} icon={ZapIcon} title={t("auth.setup.next3Title")} last>
            <p className="-mt-1.5 text-sm text-muted-foreground">{t("auth.setup.next3Desc")}</p>
          </RailStep>
        </ol>
      </section>
      {paper && (
        <Alert variant="info">
          <InfoIcon />
          <AlertDescription>{t("auth.setup.paperNote")}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2">
        <Button asChild size="lg" className="h-10 w-full">
          <Link to={createTo} onClick={onExit}>
            {t("auth.setup.createStrategy")} <ArrowRightIcon data-icon="inline-end" />
          </Link>
        </Button>
        <Button asChild variant="ghost" className="self-center text-muted-foreground">
          <Link to="/" onClick={onExit}>
            {t("auth.setup.goHome")}
          </Link>
        </Button>
      </div>
    </>
  );
}
