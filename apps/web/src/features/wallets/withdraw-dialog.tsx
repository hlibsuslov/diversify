import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { CHAINS, formatUnits, NATIVE, type Balance, type ChainKey, type Wallet, type WithdrawEstimate } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { ErrorState } from "@/components/common/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useSettings } from "@/hooks/use-settings";
import { useBalancesOf, usePrimaryWallets, useWalletBalances, useWallets, useWithdraw, useWithdrawEstimates } from "@/hooks/use-wallets";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SendAssets, type AssetRow } from "./send-assets";
import { entryText, MAX, plain, rowStatus, sendableOf, typed, type Entry, type Planned, type SendMode } from "./send-model";
import { addressProblem, SendRecipient, useDestinations, type Destination, type NewAddress } from "./send-recipient";
import { SendResult, type Sent } from "./send-result";
import { reviewNumbers, SendReview, type ReviewFacts } from "./send-review";
import { SendStepper, type SendStep } from "./send-stepper";

interface Props {
  wallet: Wallet | null;
  initialTo?: string | undefined;
  /**
   * Empties a wallet no strategy uses: among your own wallets only strategy wallets are offered, and everything it holds is
   * lined up. The recipient is still the owner's to pick.
   */
  sweep?: boolean | undefined;
  /** Where "What" starts: one token, a few, or all of them. */
  initialMode?: SendMode | undefined;
  /** The wallet was picked for the owner, not by them: start with the From step so they can send from another one. */
  pickSource?: boolean | undefined;
  onClose: () => void;
}

/**
 * Move funds from one wallet in six steps: From (which wallet, when it was not obvious), What (one token, several or all, with
 * amounts), To (a wallet of yours, a saved address or a new one), Review (the numbers), Confirm (the last word, the master
 * password for a new address) and Result (each transfer followed until it settles).
 */
export function WithdrawDialog({ wallet, initialTo, sweep = false, initialMode, pickSource = false, onClose }: Props) {
  const t = useT();
  // The wallet the owner switched to in the From step; it applies only to the wallet the dialog was opened for.
  const [switched, setSwitched] = useState<{ from: string; wallet: Wallet } | null>(null);
  // The wallet the dialog was opened for, once its From step has been passed.
  const [fromDone, setFromDone] = useState<string | null>(null);
  const sources = useSourceWallets(wallet, sweep);
  const source = wallet && switched?.from === wallet.id ? switched.wallet : wallet;
  const choosing = wallet !== null && pickSource && !sweep && sources.length > 1 && fromDone !== wallet.id;

  function close() {
    setSwitched(null);
    setFromDone(null);
    onClose();
  }

  return (
    <Modal
      open={wallet !== null}
      onOpenChange={(o) => !o && close()}
      size="md"
      title={source && !choosing ? t("wallets.transfer.title", { label: source.label }) : t("wallets.transfer.button")}
    >
      {wallet &&
        source &&
        (choosing ? (
          <SourceStep
            key={wallet.id}
            sources={sources}
            current={source.id}
            onCancel={close}
            onPick={(w) => {
              setSwitched({ from: wallet.id, wallet: w });
              setFromDone(wallet.id);
            }}
          />
        ) : (
          <TransferFlow
            key={`${source.id}:${initialTo ?? ""}:${sweep}`}
            wallet={source}
            canChange={!sweep && sources.length > 1}
            onChange={() => setFromDone(null)}
            initialTo={initialTo}
            sweep={sweep}
            initialMode={initialMode}
            onClose={close}
          />
        ))}
    </Modal>
  );
}

interface Source {
  wallet: Wallet;
  /** What it holds in USD, once known. */
  value: number | null;
  primary: boolean;
}

/** The wallets money could leave from on this chain: those with a key here, the primary one first. The opened one is always among them. */
function useSourceWallets(wallet: Wallet | null, sweep: boolean): Source[] {
  const wallets = useWallets();
  const primary = usePrimaryWallets().data?.primary.find((p) => p.chain === wallet?.chain)?.walletId;
  const list =
    wallet && !sweep
      ? (wallets.data ?? []).filter((w) => w.chain === wallet.chain && w.hasKey && w.keySource !== "watch" && (w.enabled || w.id === wallet.id))
      : [];
  const balances = useBalancesOf(list.map((w) => w.id));
  return list
    .map((w, i): Source => {
      const held = balances[i]?.data;
      return { wallet: w, primary: w.id === primary, value: held?.some((b) => b.usdValue !== null) ? held.reduce((n, b) => n + (b.usdValue ?? 0), 0) : null };
    })
    .sort((a, b) => Number(b.primary) - Number(a.primary));
}

/** The fixed bottom strip with the step's actions: they stay in view while a long list scrolls. */
function StepActions({ children }: { children: ReactNode }) {
  return (
    <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 mt-2 rounded-b-xl flex flex-wrap items-center justify-end gap-2 border-t bg-popover px-4 py-3">
      {children}
    </div>
  );
}

/** Step "From": which wallet the money leaves. Shown when the wallet was picked for the owner (a saved address's Send button). */
function SourceStep({ sources, current, onPick, onCancel }: { sources: Source[]; current: string; onPick: (w: Wallet) => void; onCancel: () => void }) {
  const t = useT();
  const [id, setId] = useState(current);
  const chain = sources[0] ? CHAINS[sources[0].wallet.chain] : undefined;
  return (
    <div className="flex flex-col gap-4">
      <SendStepper step="from" />
      <p className="text-sm text-muted-foreground">{chain ? t("wallets.transfer.fromHint", { chain: chain.name }) : ""}</p>
      <ul className="flex flex-col gap-1" role="radiogroup" aria-label={t("wallets.transfer.fromTitle")}>
        {sources.map(({ wallet: w, value, primary }) => (
          <li key={w.id}>
            <button
              type="button"
              role="radio"
              aria-checked={id === w.id}
              onClick={() => setId(w.id)}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                id === w.id && "bg-primary/10",
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{w.label}</span>
                  {primary && <Badge variant="success">{t("wallets.transfer.primaryTag")}</Badge>}
                </span>
                <span className="font-mono text-xs text-muted-foreground">{shortMiddle(w.address, 6, 4)}</span>
              </span>
              {value !== null && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t("wallets.transfer.fromAvailable", { value: formatUsd(value) })}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <StepActions>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="button" onClick={() => onPick(sources.find((s) => s.wallet.id === id)?.wallet ?? sources[0]!.wallet)}>
          {t("wallets.transfer.next")}
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </StepActions>
    </div>
  );
}

/** The wallet money leaves, on every later step, with a way back to the From step when there is more than one to pick. */
function FromChip({ wallet, value, canChange, onChange }: { wallet: Wallet; value: number | null; canChange: boolean; onChange: () => void }) {
  const t = useT();
  return (
    <div className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
      <span className="text-muted-foreground">{t("wallets.transfer.from")}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{wallet.label}</span>
        <span className="font-mono text-xs text-muted-foreground">{shortMiddle(wallet.address, 6, 4)}</span>
      </span>
      {value !== null && (
        <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
          {t("wallets.transfer.fromAvailable", { value: formatUsd(value) })}
        </span>
      )}
      {canChange && (
        <Button type="button" variant="ghost" size="sm" onClick={onChange}>
          {t("wallets.transfer.fromChange")}
        </Button>
      )}
    </div>
  );
}

type FlowStep = Exclude<SendStep, "from">;

/** A stable ref callback: it runs when the element is added, not on every render. */
const focusOnMount = (el: HTMLElement | null) => {
  el?.focus();
};

interface FlowProps {
  wallet: Wallet;
  canChange: boolean;
  onChange: () => void;
  initialTo: string | undefined;
  sweep: boolean;
  initialMode: SendMode | undefined;
  onClose: () => void;
}

function TransferFlow({ wallet, canChange, onChange, initialTo, sweep, initialMode, onClose }: FlowProps) {
  const t = useT();
  const balances = useWalletBalances(wallet.id);
  const settings = useSettings();
  const withdraw = useWithdraw();
  const live = settings.data?.tradingMode === "live";

  const [mode, setMode] = useState<SendMode>(initialMode ?? (sweep ? "all" : "single"));
  // The tokens picked in Single and Multiple, and what was chosen for each; "All" needs neither.
  const [chosen, setChosen] = useState<string[]>([]);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [to, setTo] = useState(initialTo ?? "");
  const [newAddress, setNewAddress] = useState<NewAddress>({ on: false, address: "", saveAs: "", password: "" });
  const [step, setStep] = useState<FlowStep>("what");
  // The window itself has the focus when it opens; the step headings take it from the second step on.
  const [moved, setMoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent[]>([]);
  // One id per send: a second click or a retried request reuses the same keys, and the server returns the withdrawals it already
  // created instead of sending twice. The assets sent together are one operation (GET /api/withdrawals/:groupId).
  const [groupId] = useState(() => crypto.randomUUID());

  const { own, saved } = useDestinations(wallet, sweep);
  const typedAddress = newAddress.address.trim();
  const problem = newAddress.on ? addressProblem(wallet, typedAddress) : null;
  const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  // Nothing is picked for the owner: the recipient is whoever they chose, in a list or by typing.
  const known = newAddress.on && typedAddress && !problem ? [...own, ...saved].find((d) => sameAddress(d.address, typedAddress)) : undefined;
  const dest: Destination | undefined = newAddress.on
    ? typedAddress && !problem
      ? (known ?? { address: typedAddress, label: t("wallets.transfer.newAddress"), own: false, primary: false, strategies: [], balance: null, isNew: true })
      : undefined
    : [...own, ...saved].find((d) => sameAddress(d.address, to));

  const held = balances.data ?? [];
  const tokens = held.filter((b) => b.asset !== NATIVE && b.amount !== "0");
  const native = held.find((b) => b.asset === NATIVE);
  const listed: Balance[] = [...tokens, ...(native ? [native] : [])];
  const withBalance = listed.filter((b) => b.amount !== "0");
  // Until the owner picks, a wallet with one thing to send offers it: they may still be loading when the form opens.
  const selectedAssets =
    mode === "all"
      ? tokens.map((b) => b.asset)
      : mode === "single"
        ? chosen[0]
          ? [chosen[0]]
          : withBalance.length === 1
            ? [withBalance[0]!.asset]
            : []
        : listed.filter((b) => chosen.includes(b.asset)).map((b) => b.asset);
  // A contract wallet's operator pays its fees: nothing to estimate, and all of it can be sent.
  const assets = wallet.keySource === "contract" ? [] : selectedAssets;
  const estimates = useWithdrawEstimates(wallet.id, assets, dest?.address);
  const estimateOf = (a: string): WithdrawEstimate | undefined => estimates[assets.indexOf(a)]?.data;
  const estimating = (a: string) => estimates[assets.indexOf(a)]?.isPending ?? false;

  const rows: AssetRow[] = listed.map((b) => {
    const selected = selectedAssets.includes(b.asset);
    const estimate = estimateOf(b.asset);
    const entry = entries[b.asset];
    const text = !selected ? "" : mode === "all" ? plain(BigInt(b.amount), b.decimals) : entryText(b, entry, estimate);
    const planned: Planned | null = !selected
      ? null
      : mode === "all"
        ? { asset: b.asset, symbol: b.symbol, decimals: b.decimals, amount: BigInt(b.amount), usd: b.usdValue }
        : typed(b, text);
    return {
      balance: b,
      selected,
      text,
      preset: entry?.preset ?? null,
      sendable: sendableOf(b, estimate),
      estimate,
      estimating: estimating(b.asset),
      planned,
      status: planned ? rowStatus(b, planned, text, estimate) : "empty",
    };
  });
  const plan = rows.flatMap((r) => (r.planned ? [r.planned] : []));
  const ready = plan.length > 0 && rows.every((r) => !r.planned || r.status === "ready");

  const defaultEntry = (b: Balance): Entry => entries[b.asset] ?? { preset: MAX, text: "" };
  const setEntry = (asset: string, entry: Entry) => setEntries((e) => ({ ...e, [asset]: entry }));

  function changeMode(next: SendMode) {
    setMode(next);
    if (next === "single") setChosen((c) => c.slice(0, 1));
  }
  function toggle(asset: string) {
    if (mode === "single") return setChosen([asset]);
    const b = listed.find((x) => x.asset === asset);
    if (!b) return;
    if (chosen.includes(asset)) return setChosen((c) => c.filter((a) => a !== asset));
    setEntry(asset, defaultEntry(b));
    setChosen((c) => [...c, asset]);
  }
  function selectAll() {
    setEntries((e) => {
      const next = { ...e };
      for (const b of withBalance) next[b.asset] ??= { preset: MAX, text: "" };
      return next;
    });
    setChosen(withBalance.map((b) => b.asset));
  }

  function goTo(next: FlowStep) {
    setError(null);
    setMoved(true);
    setStep(next);
  }

  async function send() {
    if (!dest) return;
    // The fee can leave nothing of the chain's coin to send: say so before anything is queued.
    if (plan.some((p) => p.asset === NATIVE) && estimateOf(NATIVE)?.max === "0") return setError(t("wallets.transfer.feeTakesAll"));
    setError(null);
    const queued: Sent[] = [];
    for (const p of plan) {
      try {
        queued.push({
          ...p,
          queued: await withdraw.mutateAsync({
            walletId: wallet.id,
            asset: p.asset,
            amount: p.amount.toString(),
            to: dest.address,
            idempotencyKey: `${groupId}:${p.asset}`,
            groupId,
            ...(dest.isNew
              ? { confirmNewAddress: { password: newAddress.password, ...(newAddress.saveAs.trim() ? { saveAs: newAddress.saveAs.trim() } : {}) } }
              : {}),
          }),
        });
      } catch (err) {
        setError(`${p.symbol}: ${err instanceof Error ? err.message : t("wallets.withdraw.failed")}`);
        break;
      }
    }
    if (queued.length > 0) {
      setSent(queued);
      setMoved(true);
      setStep("result");
    }
  }

  const facts: ReviewFacts | null = dest ? { wallet, dest, plan, balances: held, estimateOf } : null;
  const fromValue = held.some((b) => b.usdValue !== null) ? held.reduce((n, b) => n + (b.usdValue ?? 0), 0) : null;
  const stepTitle = t(
    `wallets.transfer.step${step === "what" ? "What" : step === "to" ? "To" : step === "review" ? "Review" : step === "confirm" ? "Confirm" : "Result"}`,
  );

  return (
    <div className="flex flex-col gap-4">
      <SendStepper step={step} />
      {/* A new step starts at its heading (it is a new element for each step), so a screen reader says where it is and the keyboard goes on from there. */}
      <h3 key={step} ref={moved ? focusOnMount : undefined} tabIndex={-1} className="sr-only outline-none">
        {stepTitle}
      </h3>
      {(step === "what" || step === "to") && <FromChip wallet={wallet} value={fromValue} canChange={canChange} onChange={onChange} />}

      {step === "what" && (
        <>
          {sweep && <p className="text-sm text-muted-foreground">{t("wallets.transfer.sweepNote")}</p>}
          {balances.isError && !balances.data ? (
            <ErrorState error={balances.error} onRetry={() => void balances.refetch()} title={t("wallets.card.balancesUnavailable")} className="p-4" />
          ) : (
            <SendAssets
              chain={wallet.chain}
              mode={mode}
              onMode={changeMode}
              rows={rows}
              loading={balances.isPending}
              onToggle={toggle}
              onSelectAll={selectAll}
              onDeselectAll={() => setChosen([])}
              onText={(asset, text) => setEntry(asset, { preset: null, text })}
              onPreset={(asset, pct) => setEntry(asset, { preset: pct, text: "" })}
            />
          )}
          <StepActions>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!ready} onClick={() => goTo("to")}>
              {t("wallets.transfer.next")}
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          </StepActions>
        </>
      )}

      {step === "to" && (
        <>
          <SendRecipient
            wallet={wallet}
            sweep={sweep}
            own={own}
            saved={saved}
            value={dest?.address}
            onPick={(address) => {
              setNewAddress((n) => ({ ...n, on: false }));
              setTo(address);
            }}
            newAddress={newAddress}
            onNewAddress={(patch) => setNewAddress((n) => ({ ...n, ...patch }))}
            problem={problem}
            known={known}
          />
          <StepActions>
            <Button type="button" variant="outline" onClick={() => goTo("what")}>
              <ArrowLeftIcon data-icon="inline-start" />
              {t("wallets.transfer.back")}
            </Button>
            <Button type="button" disabled={!dest} onClick={() => goTo("review")}>
              {t("wallets.transfer.review")}
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          </StepActions>
        </>
      )}

      {step === "review" && facts && (
        <>
          <SendReview {...facts} />
          <StepActions>
            <Button type="button" variant="outline" onClick={() => goTo("to")}>
              <ArrowLeftIcon data-icon="inline-start" />
              {t("wallets.transfer.back")}
            </Button>
            <Button type="button" onClick={() => goTo("confirm")}>
              {t("wallets.transfer.toConfirm")}
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          </StepActions>
        </>
      )}

      {step === "confirm" && facts && (
        <ConfirmStep
          facts={facts}
          chain={wallet.chain}
          live={live}
          newAddress={newAddress}
          onPassword={(password) => setNewAddress((n) => ({ ...n, password }))}
          error={error}
          pending={withdraw.isPending}
          onBack={() => goTo("review")}
          onConfirm={() => void send()}
        />
      )}

      {step === "result" && <SendResult wallet={wallet} sent={sent} live={live} error={error} onClose={onClose} />}
    </div>
  );
}

/** Step "Confirm": the transfer in one sentence, whether it is real money, the master password for a new address, and the button. */
function ConfirmStep({
  facts,
  chain,
  live,
  newAddress,
  onPassword,
  error,
  pending,
  onBack,
  onConfirm,
}: {
  facts: ReviewFacts;
  chain: ChainKey;
  live: boolean;
  newAddress: NewAddress;
  onPassword: (password: string) => void;
  error: string | null;
  pending: boolean;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const { plan, dest } = facts;
  const { received } = reviewNumbers(facts);
  const needsPassword = dest.isNew === true;
  const amounts = plan.map((p) => `${formatUnits(received(p), p.decimals, 6)} ${p.symbol}`);
  const summary = t("wallets.transfer.confirmSummary", {
    assets: plan.length <= 3 ? amounts.join(", ") : t.plural("wallets.transfer.assetsCount", plan.length),
    address: shortMiddle(dest.address, 6, 6),
    chain: CHAINS[chain].name,
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!pending && (!needsPassword || newAddress.password)) onConfirm();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm font-medium">{summary}</p>
      <p className="text-sm text-muted-foreground tabular-nums">{t.plural("wallets.transfer.transactionsCount", plan.length)}</p>
      <Alert variant={live ? "warning" : "info"} role="note">
        <AlertDescription>{live ? t("wallets.transfer.live") : t("wallets.withdraw.paper")}</AlertDescription>
      </Alert>
      {needsPassword && (
        <Field>
          <FieldLabel htmlFor="send-password">{t("wallets.transfer.masterPassword")}</FieldLabel>
          <Input
            id="send-password"
            type="password"
            value={newAddress.password}
            onChange={(ev) => onPassword(ev.target.value)}
            autoComplete="current-password"
            aria-describedby="send-password-note"
          />
          <p id="send-password-note" className="text-xs text-muted-foreground">
            {t("wallets.transfer.passwordNeeded")}
          </p>
        </Field>
      )}
      {error && <FieldError role="alert">{error}</FieldError>}
      <StepActions>
        <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
          <ArrowLeftIcon data-icon="inline-start" />
          {t("wallets.transfer.back")}
        </Button>
        <Button type="submit" disabled={pending || (needsPassword && !newAddress.password)}>
          {pending && <Spinner data-icon="inline-start" />}
          {t("wallets.transfer.confirm")}
        </Button>
      </StepActions>
    </form>
  );
}
