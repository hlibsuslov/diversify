import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { EyeIcon, EyeOffIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Mascot } from "@/components/common/mascot";
import { SecretHeader } from "@/components/common/secret-header";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useConfirmSeedBackup, useCreateSeed, useRevealSeed } from "@/hooks/use-vault";
import { useT, type MessageKey } from "@/lib/i18n";
import { WordGrid } from "./word-grid";

/** create / import a phrase; backup = show it and prove it was written down; reveal = only show an already backed-up phrase. */
export type SeedFlowMode = "create" | "import" | "backup" | "reveal";
type Step = "start" | "write" | "verify" | "done";

const TITLES: Record<SeedFlowMode, MessageKey> = {
  create: "wallets.security.seed.titleCreate",
  import: "wallets.security.seed.titleImport",
  backup: "wallets.security.seed.titleBackup",
  reveal: "wallets.security.seed.titleReveal",
};

const splitWords = (phrase: string) => phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Three distinct random positions, in ascending order. */
function pickPositions(total: number): number[] {
  const picked = new Set<number>();
  while (picked.size < Math.min(3, total)) picked.add(Math.floor(Math.random() * total));
  return [...picked].sort((a, b) => a - b);
}

interface SeedFlowProps {
  mode: SeedFlowMode;
  /** A phrase the caller has just created: the flow starts at writing it down. */
  phrase?: string | undefined;
  /** Leave from the first step. */
  onClose: () => void;
  /** Laid out on the page (setup stepper) instead of inside a dialog. */
  inline?: boolean;
  /** Called right after the backup is confirmed; replaces the flow's own "done" screen. */
  onBackedUp?: () => void;
  /** Adds a "Later" way out of the verify step. The phrase stays flagged as not backed up. */
  onLater?: () => void;
}

/** Title and one line of context: a dialog header in a dialog, a plain heading on the page. `secret`: there is something not to look at. */
function Heading({ inline, secret, error, title, children }: { inline: boolean; secret: boolean; error: Error | null; title: string; children: ReactNode }) {
  if (!inline) {
    return (
      <SecretHeader typed={secret} error={error} small title={title}>
        {children}
      </SecretHeader>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-center">
      <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
      <p className="text-sm text-balance text-muted-foreground">{children}</p>
    </div>
  );
}

function Actions({ inline, children }: { inline: boolean; children: ReactNode }) {
  if (!inline) return <DialogFooter>{children}</DialogFooter>;
  return <div className="flex flex-col-reverse gap-2 [&>button]:h-control-prominent [&>button]:rounded-xl [&>button]:text-base">{children}</div>;
}

export function SeedFlow({ mode, phrase, onClose, inline = false, onBackedUp, onLater }: SeedFlowProps) {
  const t = useT();
  const [step, setStep] = useState<Step>(phrase ? "write" : "start");
  const [words, setWords] = useState<string[]>(() => (phrase ? splitWords(phrase) : []));
  const [count, setCount] = useState<"12" | "24">("24");
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateSeed();
  const revealSeed = useRevealSeed();
  const confirm = useConfirmSeedBackup();

  async function start(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (mode === "create") {
        const res = await create.mutateAsync({ mode: "generate", words: count === "12" ? 12 : 24 });
        setWords(splitWords(res.mnemonic));
        create.reset();
        setStep("write");
      } else if (mode === "import") {
        const list = splitWords(typed);
        if (![12, 15, 18, 21, 24].includes(list.length)) return setError(t("wallets.security.seed.wordCount"));
        await create.mutateAsync({ mode: "import", mnemonic: list.join(" ") });
        create.reset();
        setWords(list);
        setStep("verify");
        setTyped("");
      } else {
        const res = await revealSeed.mutateAsync(password);
        setWords(splitWords(res.mnemonic));
        // Keep the phrase in this component's state only: drop the mutation's copy of it and of the password.
        revealSeed.reset();
        setPassword("");
        setStep("write");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.security.seed.error"));
    }
  }

  const pending = create.isPending || revealSeed.isPending;
  return (
    <>
      <Heading inline={inline} secret={words.length + password.length + typed.length > 0} error={revealSeed.error} title={t(TITLES[mode])}>
        {step === "start" && mode === "create" && t("wallets.security.seed.introCreate")}
        {step === "start" && mode === "import" && t("wallets.security.seed.introImport")}
        {step === "start" && (mode === "backup" || mode === "reveal") && t("wallets.security.seed.introBackup")}
        {step === "write" && t("wallets.security.seed.introWrite")}
        {step === "verify" && t("wallets.security.seed.introVerify")}
        {step === "done" && t("wallets.security.seed.introDone")}
      </Heading>

      {step === "start" && (
        <form onSubmit={(e) => void start(e)} className="flex flex-col gap-5">
          {mode === "create" && (
            <Field>
              <FieldLabel id="words-label">{t("wallets.security.seed.length")}</FieldLabel>
              <SegmentedControl value={count} onValueChange={(v) => setCount(v as "12" | "24")} aria-labelledby="words-label" width="full">
                <SegmentedControlItem value="12">{t("wallets.security.seed.words12")}</SegmentedControlItem>
                <SegmentedControlItem value="24">{t("wallets.security.seed.words24")}</SegmentedControlItem>
              </SegmentedControl>
              <FieldDescription>{t("wallets.security.seed.lengthHelp")}</FieldDescription>
            </Field>
          )}
          {mode === "import" && (
            <Field>
              <FieldLabel htmlFor="seed-import">{t("wallets.security.seed.yourPhrase")}</FieldLabel>
              <Textarea
                id="seed-import"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                rows={3}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                className="font-mono"
                placeholder={t("wallets.security.seed.placeholder")}
              />
              <FieldDescription>{t("wallets.security.seed.phraseHelp")}</FieldDescription>
            </Field>
          )}
          {(mode === "backup" || mode === "reveal") && (
            <Field>
              <FieldLabel htmlFor="seed-password">{t("auth.vault.masterPassword")}</FieldLabel>
              <Input
                id="seed-password"
                size="xl"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          {error && <FieldError role="alert">{error}</FieldError>}
          <Actions inline={inline}>
            <Button type="button" variant="outline" onClick={onClose}>
              {inline ? t("common.back") : t("common.cancel")}
            </Button>
            <Button type="submit" disabled={(mode === "import" && !typed.trim()) || ((mode === "backup" || mode === "reveal") && !password)} loading={pending}>
              {mode === "create"
                ? t("wallets.security.seed.submitCreate")
                : mode === "import"
                  ? t("wallets.security.seed.submitImport")
                  : t("wallets.security.seed.submitShow")}
            </Button>
          </Actions>
        </form>
      )}

      {step === "write" && (
        <Write
          inline={inline}
          words={words}
          reveal={mode === "reveal"}
          onWritten={() => setStep("verify")}
          onDone={() => {
            setWords([]);
            onClose();
          }}
        />
      )}

      {step === "verify" && (
        <Verify
          inline={inline}
          words={words}
          pending={confirm.isPending}
          error={confirm.isError ? confirm.error.message : null}
          onBack={mode === "import" ? onClose : () => setStep("write")}
          onLater={onLater}
          onVerified={async () => {
            await confirm.mutateAsync();
            setWords([]);
            if (onBackedUp) onBackedUp();
            else setStep("done");
          }}
        />
      )}

      {step === "done" && (
        <div className="flex flex-col gap-4">
          <Alert variant="success" figure={<Mascot mood="glad" live className="-my-2 -ml-2 size-18" />}>
            <AlertTitle>{t("wallets.security.seed.backedUp")}</AlertTitle>
            <AlertDescription>{t("wallets.security.seed.backedUpDesc")}</AlertDescription>
          </Alert>
          <Actions inline={inline}>
            <Button
              onClick={() => {
                toast.success(t("wallets.security.seed.backedUp"));
                onClose();
              }}
            >
              {t("common.done")}
            </Button>
          </Actions>
        </div>
      )}
    </>
  );
}

/**
 * The words, hidden until the owner asks for them, hidden again with one press or as soon as the tab goes to the
 * background. Hidden means not in the page at all, not blurred. Nothing is copied to the clipboard.
 */
function Write({ inline, words, reveal, onWritten, onDone }: { inline: boolean; words: string[]; reveal: boolean; onWritten: () => void; onDone: () => void }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") setShown(false);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <Alert variant="warning" icon={<TriangleAlertIcon />}>
        <AlertTitle>{t("wallets.security.seed.warningTitle")}</AlertTitle>
        <AlertDescription>{t("wallets.security.seed.warning")}</AlertDescription>
      </Alert>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {shown ? t("wallets.security.seed.shownNote") : t("wallets.security.seed.hiddenNote")}
        </p>
        <Button
          variant="outline"
          size={inline ? "xl" : "default"}
          onClick={() => {
            setShown(!shown);
            setSeen(true);
          }}
        >
          {shown ? <EyeOffIcon data-icon="inline-start" /> : <EyeIcon data-icon="inline-start" />}
          {shown ? t("wallets.security.seed.hideWords") : t("wallets.security.seed.showWords")}
        </Button>
      </div>
      <WordGrid words={words} hidden={!shown} />
      <Actions inline={inline}>
        {reveal ? (
          <Button onClick={onDone}>{t("common.done")}</Button>
        ) : (
          <Button disabled={!seen} onClick={onWritten}>
            {t("wallets.security.seed.written")}
          </Button>
        )}
      </Actions>
    </div>
  );
}

function Verify({
  inline,
  words,
  pending,
  error,
  onBack,
  onLater,
  onVerified,
}: {
  inline: boolean;
  words: string[];
  pending: boolean;
  error: string | null;
  onBack: () => void;
  onLater: (() => void) | undefined;
  onVerified: () => Promise<void>;
}) {
  const t = useT();
  const positions = useMemo(() => pickPositions(words.length), [words.length]);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [wrong, setWrong] = useState<number[]>([]);
  const first = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const bad = positions.filter((p) => (answers[p] ?? "").trim().toLowerCase() !== words[p]);
    setWrong(bad);
    if (bad.length > 0) {
      first.current?.focus();
      return;
    }
    try {
      await onVerified();
    } catch {
      // Shown through the `error` prop.
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">{t("wallets.security.seed.verifyIntro")}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        {positions.map((p, i) => (
          <Field key={p} data-invalid={wrong.includes(p) || undefined}>
            <FieldLabel htmlFor={`verify-${p}`}>{t("wallets.security.seed.word", { n: p + 1 })}</FieldLabel>
            <Input
              id={`verify-${p}`}
              size="xl"
              ref={i === 0 ? first : undefined}
              value={answers[p] ?? ""}
              onChange={(e) => setAnswers((a) => ({ ...a, [p]: e.target.value }))}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-invalid={wrong.includes(p)}
              className="font-mono"
            />
            {wrong.includes(p) && <FieldError>{t("wallets.security.seed.mismatch")}</FieldError>}
          </Field>
        ))}
      </div>
      {error && <FieldError role="alert">{error}</FieldError>}
      <Actions inline={inline}>
        {onLater && (
          <Button type="button" variant="ghost" onClick={onLater}>
            {t("wallets.security.seed.later")}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onBack}>
          {t("common.back")}
        </Button>
        <Button type="submit" disabled={positions.some((p) => !(answers[p] ?? "").trim())} loading={pending}>
          {t("wallets.security.seed.confirm")}
        </Button>
      </Actions>
    </form>
  );
}
