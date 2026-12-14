import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { useExecutionAction } from "@/hooks/use-activity";
import { CHAINS, type Execution, formatUnits, NATIVE, parseUnits, TERMINAL_STATUSES, toFloat, type Wallet, type WithdrawEstimate } from "@diversify/shared";
import { Address } from "@/components/common/address";
import { ChainIcon } from "@/components/common/chain-icon";
import { Modal } from "@/components/common/modal";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { useAddressBook } from "@/hooks/use-address-book";
import { useSettings } from "@/hooks/use-settings";
import { useStrategies } from "@/hooks/use-strategies";
import { useBalancesOf, usePrimaryWallets, useTrackedWithdrawals, useWalletBalances, useWallets, useWithdraw, useWithdrawEstimates } from "@/hooks/use-wallets";
import { formatUsd, normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** "All tokens" sends every token the wallet holds, keeping the chain coin for fees. */
const ALL = "__all__";
const CHIPS = [25, 50, 75] as const;
const MAX = 100;

interface Destination {
  address: string;
  label: string;
  own: boolean;
  /** Strategies that use this wallet (own wallets only). */
  strategies: string[];
  /** What the wallet holds, for the row (own wallets only; the server knows no balance for a saved address). */
  balance: string | null;
}

interface Planned {
  asset: string;
  symbol: string;
  decimals: number;
  amount: bigint;
  usd: number | null;
}

interface Sent extends Planned {
  queued: Execution;
}

interface Props {
  wallet: Wallet | null;
  initialTo?: string | undefined;
  /**
   * Empties a wallet no strategy uses: among your own wallets only strategy wallets are offered, and the first of them
   * is picked until the owner chooses another destination.
   */
  sweep?: boolean | undefined;
  onClose: () => void;
}

/** Move funds from one wallet: to a saved address or to another of your wallets, one token or all of them, with a review step. */
export function WithdrawDialog({ wallet, initialTo, sweep = false, onClose }: Props) {
  const t = useT();
  return (
    <Modal open={wallet !== null} onOpenChange={(o) => !o && onClose()} size="sm" title={wallet ? t("wallets.transfer.title", { label: wallet.label }) : ""}>
      {wallet && <TransferForm key={`${wallet.id}:${initialTo ?? ""}:${sweep}`} wallet={wallet} initialTo={initialTo} sweep={sweep} onClose={onClose} />}
    </Modal>
  );
}

/** Base units as a plain decimal for the amount field ("1234.5", no grouping). */
const plain = (value: bigint, decimals: number) => formatUnits(value, decimals, decimals).replace(/,/g, "");

/** A fee in two significant digits, rounded up so the shown fee is never below the real one. */
function feeText(value: bigint, decimals: number): string {
  const step = 10n ** BigInt(Math.max(0, value.toString().length - 2));
  return formatUnits(((value + step - 1n) / step) * step, decimals, decimals);
}

function TransferForm({ wallet, initialTo, sweep, onClose }: { wallet: Wallet; initialTo: string | undefined; sweep: boolean; onClose: () => void }) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const balances = useWalletBalances(wallet.id);
  const settings = useSettings();
  const withdraw = useWithdraw();
  const live = settings.data?.tradingMode === "live";

  const tokens = (balances.data ?? []).filter((b) => b.asset !== NATIVE && b.amount !== "0");
  const native = (balances.data ?? []).find((b) => b.asset === NATIVE);
  // Until the owner picks, the choice follows the balances: they may still be loading when the form opens.
  const [picked, setAsset] = useState<string | null>(null);
  const asset = picked ?? (tokens.length > 1 ? ALL : (tokens[0]?.asset ?? NATIVE));
  const [amount, setAmount] = useState("");
  const [preset, setPreset] = useState<number | null>(null);
  const [to, setTo] = useState(initialTo ?? "");
  const [step, setStep] = useState<"form" | "review" | "status">("form");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent[]>([]);
  // One id per send: a second click or a retried request reuses the same keys, and the server returns the withdrawals it already
  // created instead of sending twice. The assets sent together are one operation (GET /api/withdrawals/:groupId).
  const [groupId] = useState(() => crypto.randomUUID());

  const { own: ownWallets, saved } = useDestinations(wallet, sweep);
  // The primary wallet of this chain comes first: where the owner said money goes back to.
  const primaryAddress = usePrimaryWallets()
    .data?.primary.find((p) => p.chain === wallet.chain)
    ?.address.toLowerCase();
  const own = [...ownWallets].sort((a, b) => Number(b.address.toLowerCase() === primaryAddress) - Number(a.address.toLowerCase() === primaryAddress));
  // A sweep starts on the first strategy wallet (they come first) until the owner picks another destination.
  const chosen = to || (sweep ? (own[0]?.address ?? "") : "");
  // Another address, typed by the owner: checked here for its shape and for sending to itself, confirmed with the master password.
  const [newAddress, setNewAddress] = useState<{ on: boolean; address: string; password: string; saveAs: string }>({
    on: false,
    address: "",
    password: "",
    saveAs: "",
  });
  const typedAddress = newAddress.address.trim();
  const typedProblem =
    !newAddress.on || !typedAddress
      ? null
      : !looksLikeAddress(wallet.chain, typedAddress)
        ? "format"
        : typedAddress.toLowerCase() === wallet.address.toLowerCase()
          ? "self"
          : null;
  const dest: (Destination & { isNew?: boolean }) | undefined =
    newAddress.on && typedAddress && !typedProblem
      ? { address: typedAddress, label: t("wallets.transfer.newAddress"), own: false, strategies: [], balance: null, isNew: true }
      : newAddress.on
        ? undefined
        : [...own, ...saved].find((d) => d.address.toLowerCase() === chosen.toLowerCase());

  const selected = asset === ALL ? null : asset === NATIVE ? native : tokens.find((b) => b.asset === asset);
  // A contract wallet's operator pays its fees: nothing to estimate, and all of it can be sent.
  const assets = wallet.keySource === "contract" ? [] : asset === ALL ? tokens.map((b) => b.asset) : selected ? [selected.asset] : [];
  const estimates = useWithdrawEstimates(wallet.id, assets, dest?.address);
  const estimateOf = (a: string): WithdrawEstimate | undefined => estimates[assets.indexOf(a)]?.data;
  const estimating = (a: string) => estimates[assets.indexOf(a)]?.isPending ?? false;

  // What will be sent: one row per token, amounts in base units.
  const plan: Planned[] =
    asset === ALL
      ? tokens.map((b) => ({ asset: b.asset, symbol: b.symbol, decimals: b.decimals, amount: BigInt(b.amount), usd: b.usdValue }))
      : selected
        ? [typed(selected, amount)]
        : [];

  // Solana: each token sent to an address that never held it opens an account there, paid from this wallet.
  const solanaRent = wallet.chain === "solana" ? plan.filter((p) => p.asset !== NATIVE).length * 0.003 : 0;

  function review() {
    setError(null);
    if (!dest) return setError(t("wallets.transfer.pickDestination"));
    if (plan.length === 0) return setError(t("wallets.transfer.nothing"));
    for (const p of plan) {
      if (p.amount <= 0n) return setError(t("wallets.withdraw.aboveZero"));
      const have = (balances.data ?? []).find((b) => b.asset === p.asset);
      if (have && p.amount > BigInt(have.amount)) return setError(t("wallets.withdraw.aboveBalance"));
      if (p.asset === NATIVE && estimateOf(NATIVE)?.max === "0") return setError(t("wallets.transfer.feeTakesAll"));
    }
    setStep("review");
  }

  async function send() {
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
            to: dest!.address,
            idempotencyKey: `${groupId}:${p.asset}`,
            groupId,
            ...(dest!.isNew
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
      setStep("status");
    }
  }

  if (step === "status") return <SendStatus wallet={wallet} sent={sent} live={live} error={error} onClose={onClose} />;

  if (step === "review" && dest) {
    const nativeEstimate = estimateOf(NATIVE);
    // The engine sends a native amount the fee doesn't fit beside as the balance minus the fee; the review says so up front.
    const received = (p: Planned) => (p.asset === NATIVE && nativeEstimate && p.amount > BigInt(nativeEstimate.max) ? BigInt(nativeEstimate.max) : p.amount);
    const clamped = plan.find((p) => received(p) !== p.amount);
    const fees = plan.map((p) => estimateOf(p.asset));
    const fee = fees.every((f) => f !== undefined) ? fees.reduce((sum, f) => sum + BigInt(f!.fee), 0n) : null;
    const feeUsd = fees.every((f) => f?.feeUsd != null) ? fees.reduce((sum, f) => sum + (f?.feeUsd ?? 0), 0) : null;
    return (
      <div className="flex flex-col gap-5">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
          <dt className="text-muted-foreground">{t("wallets.transfer.from")}</dt>
          <dd className="flex min-w-0 flex-col">
            <span className="font-medium">{wallet.label}</span>
            <span className="font-mono text-xs text-muted-foreground">{shortMiddle(wallet.address, 6, 6)}</span>
          </dd>
          <dt className="text-muted-foreground">{t("wallets.transfer.to")}</dt>
          <dd className="flex min-w-0 flex-col">
            <span className="font-medium">
              {dest.label} {dest.own && <span className="text-xs font-normal text-muted-foreground">· {t("wallets.transfer.yourWallet")}</span>}
            </span>
            <span className="font-mono text-xs break-all text-muted-foreground">{dest.address}</span>
          </dd>
          <dt className="text-muted-foreground">{t("wallets.transfer.received")}</dt>
          <dd>
            <ul className="flex flex-col gap-1.5">
              {plan.map((p) => (
                <li key={p.asset} className="flex items-center gap-2">
                  <TokenIcon chain={wallet.chain} asset={p.asset} symbol={p.symbol} size="sm" />
                  <span className="flex-1 font-medium tabular-nums">
                    {formatUnits(received(p), p.decimals, 6)} {p.symbol}
                  </span>
                  {p.usd !== null && <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(p.usd)}</span>}
                </li>
              ))}
            </ul>
          </dd>
          <dt className="text-muted-foreground">{t("wallets.transfer.networkFee")}</dt>
          <dd className="tabular-nums">
            {fee === null ? (
              <span className="text-muted-foreground">{t("wallets.transfer.feeUnknown")}</span>
            ) : (
              <>
                {t("wallets.transfer.feeValue", { fee: feeText(fee, chain.nativeDecimals), symbol: chain.nativeSymbol })}
                {feeUsd !== null && <span className="text-xs text-muted-foreground"> · {formatUsd(feeUsd)}</span>}
              </>
            )}
          </dd>
        </dl>
        {clamped && (
          <p className="text-sm text-muted-foreground">
            {t("wallets.transfer.minusFee", { amount: formatUnits(received(clamped), clamped.decimals, 6), symbol: clamped.symbol })}
          </p>
        )}
        {solanaRent > 0 && !dest.own && <p className="text-sm text-muted-foreground">{t("wallets.transfer.rentNote", { sol: solanaRent.toFixed(3) })}</p>}
        <p className="text-sm text-muted-foreground">{live ? t("wallets.transfer.live") : t("wallets.withdraw.paper")}</p>
        {error && <FieldError role="alert">{error}</FieldError>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setStep("form")} disabled={withdraw.isPending}>
            {t("wallets.transfer.back")}
          </Button>
          <Button onClick={() => void send()} disabled={withdraw.isPending}>
            {withdraw.isPending && <Spinner data-icon="inline-start" />}
            {t("wallets.transfer.confirm")}
          </Button>
        </div>
      </div>
    );
  }

  const estimate = selected ? estimateOf(selected.asset) : undefined;
  // Without an estimate (the RPC is down) the whole balance is offered: the engine still takes the fee out of a native amount.
  const sendable = selected ? (estimate ? BigInt(estimate.max) : BigInt(selected.amount)) : 0n;
  function pick(pct: number) {
    if (!selected) return;
    setAmount(plain((sendable * BigInt(pct)) / 100n, selected.decimals));
    setPreset(pct);
  }

  return (
    <div className="flex flex-col gap-5">
      {sweep && <p className="text-sm text-muted-foreground">{t("wallets.transfer.sweepNote")}</p>}
      <Field>
        <FieldLabel>{t("wallets.transfer.what")}</FieldLabel>
        <ul className="flex flex-col gap-1" role="radiogroup" aria-label={t("wallets.transfer.what")}>
          {tokens.length > 1 && (
            <Choice active={asset === ALL} onClick={() => setAsset(ALL)}>
              <span className="flex-1 font-medium">{t("wallets.transfer.allTokens", { count: tokens.length })}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(tokens.reduce((n, b) => n + (b.usdValue ?? 0), 0))}</span>
            </Choice>
          )}
          {[...tokens, ...(native ? [native] : [])].map((b) => (
            <Choice
              key={b.asset}
              active={asset === b.asset}
              onClick={() => {
                setAsset(b.asset);
                setAmount("");
                setPreset(null);
              }}
            >
              <TokenIcon chain={wallet.chain} asset={b.asset} symbol={b.symbol} size="sm" />
              <span className="flex-1 font-medium">{b.symbol}</span>
              <span className="text-sm tabular-nums">{formatUnits(b.amount, b.decimals, 6)}</span>
            </Choice>
          ))}
        </ul>
        {balances.isPending && <Spinner />}
      </Field>

      {selected && (
        <Field>
          <FieldLabel htmlFor="transfer-amount">{t("wallets.withdraw.amount")}</FieldLabel>
          <InputGroup className="h-14">
            <InputGroupInput
              id="transfer-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setPreset(null);
              }}
              placeholder="0.0"
              autoComplete="off"
              className="text-2xl tabular-nums md:text-2xl"
            />
            <InputGroupAddon align="inline-end" className="gap-1.5 text-base text-foreground">
              <TokenIcon chain={wallet.chain} asset={selected.asset} symbol={selected.symbol} size="sm" />
              {selected.symbol}
            </InputGroupAddon>
          </InputGroup>
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground tabular-nums">
            <span>{plan[0] && plan[0].amount > 0n && plan[0].usd !== null ? `≈ ${formatUsd(plan[0].usd)}` : ""}</span>
            <span>{t("wallets.transfer.balance", { amount: formatUnits(selected.amount, selected.decimals, 6), symbol: selected.symbol })}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[...CHIPS, MAX].map((pct) => (
              <Button
                key={pct}
                type="button"
                size="xs"
                variant={preset === pct ? "secondary" : "outline"}
                aria-pressed={preset === pct}
                aria-label={pct === MAX ? t("wallets.transfer.maxLabel") : t("wallets.transfer.chipLabel", { pct })}
                disabled={estimating(selected.asset) || sendable <= 0n}
                onClick={() => pick(pct)}
              >
                {pct === MAX ? t("wallets.withdraw.max") : t("wallets.transfer.chip", { pct })}
              </Button>
            ))}
          </div>
          {preset === MAX && selected.asset === NATIVE && estimate && (
            <p className="text-xs text-muted-foreground tabular-nums">
              {t("wallets.transfer.maxNote", {
                amount: formatUnits(sendable, selected.decimals, 6),
                symbol: selected.symbol,
                fee: feeText(BigInt(estimate.fee), chain.nativeDecimals),
              })}
            </p>
          )}
        </Field>
      )}

      <Field>
        <FieldLabel>{t("wallets.transfer.to")}</FieldLabel>
        <DestinationPicker
          chain={wallet.chain}
          own={own}
          saved={saved}
          value={newAddress.on ? undefined : dest?.address}
          onChange={(a) => {
            setNewAddress((n) => ({ ...n, on: false }));
            setTo(a);
          }}
        />
        {!sweep && (
          <div className="flex flex-col gap-2">
            <Button variant="link" size="sm" className="self-start px-0" onClick={() => setNewAddress((n) => ({ ...n, on: !n.on }))}>
              {newAddress.on ? t("wallets.transfer.useListed") : t("wallets.transfer.anotherAddress")}
            </Button>
            {newAddress.on && (
              <div className="flex flex-col gap-2 rounded-lg border p-3">
                <Input
                  value={newAddress.address}
                  onChange={(ev) => setNewAddress((n) => ({ ...n, address: ev.target.value }))}
                  placeholder={t("wallets.transfer.addressPlaceholder", { chain: chain.name })}
                  aria-label={t("wallets.transfer.newAddress")}
                  aria-invalid={typedProblem !== null}
                  className="font-mono text-xs"
                  autoComplete="off"
                  spellCheck={false}
                />
                {typedProblem && (
                  <FieldError>{t(typedProblem === "self" ? "wallets.transfer.selfAddress" : "wallets.transfer.badAddress", { chain: chain.name })}</FieldError>
                )}
                <p className="text-xs text-muted-foreground">{t("wallets.transfer.newAddressNote", { chain: chain.name })}</p>
                <Input
                  type="password"
                  value={newAddress.password}
                  onChange={(ev) => setNewAddress((n) => ({ ...n, password: ev.target.value }))}
                  placeholder={t("wallets.transfer.masterPassword")}
                  aria-label={t("wallets.transfer.masterPassword")}
                  autoComplete="current-password"
                />
                <Input
                  value={newAddress.saveAs}
                  onChange={(ev) => setNewAddress((n) => ({ ...n, saveAs: ev.target.value }))}
                  placeholder={t("wallets.transfer.saveAs")}
                  aria-label={t("wallets.transfer.saveAs")}
                  maxLength={64}
                />
              </div>
            )}
          </div>
        )}
      </Field>

      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={review} disabled={!dest || (dest.isNew === true && !newAddress.password) || (selected !== null && selected !== undefined && !amount)}>
          {t("wallets.transfer.review")}
        </Button>
      </div>
    </div>
  );
}

/** The typed amount of one token; an amount that doesn't parse is -1, which the review refuses. */
function typed(b: { asset: string; symbol: string; decimals: number; amount: string; usdValue: number | null }, amount: string): Planned {
  let base = -1n;
  try {
    base = parseUnits(normalizeDecimal(amount || "0"), b.decimals);
  } catch {}
  return { asset: b.asset, symbol: b.symbol, decimals: b.decimals, amount: base, usd: usdOf(b, base) };
}

/** USD value of `amount` at the price the balance was valued at; null when the balance has no USD value. */
function usdOf(b: { amount: string; decimals: number; usdValue: number | null }, amount: bigint): number | null {
  const held = toFloat(b.amount, b.decimals);
  if (b.usdValue === null || held <= 0 || amount < 0n) return null;
  return (b.usdValue / held) * toFloat(amount, b.decimals);
}

/**
 * Where funds may go, as the server allows it: another enabled wallet on this chain whose key is held here (strategy wallets
 * first), or a saved address on this chain. Never a typed address. A sweep moves money to where it is invested, so it
 * offers only strategy wallets among your own, never another wallet no strategy uses.
 */
function useDestinations(wallet: Wallet, sweep: boolean): { own: Destination[]; saved: Destination[] } {
  const wallets = useWallets();
  const book = useAddressBook();
  const strategies = useStrategies();
  const others = (wallets.data ?? []).filter((w) => w.chain === wallet.chain && w.enabled && w.id !== wallet.id && w.hasKey && w.keySource !== "watch");
  const balances = useBalancesOf(others.map((w) => w.id));
  const chain = CHAINS[wallet.chain];
  const own = others
    .map((w, i): Destination => {
      const held = balances[i]?.data;
      const usd = held?.some((b) => b.usdValue !== null) ? held.reduce((n, b) => n + (b.usdValue ?? 0), 0) : null;
      const coin = held?.find((b) => b.asset === NATIVE);
      return {
        address: w.address,
        label: w.label,
        own: true,
        strategies: (strategies.data ?? []).filter((s) => s.walletId === w.id).map((s) => s.name),
        balance: usd !== null ? formatUsd(usd) : coin ? `${formatUnits(coin.amount, coin.decimals, 6)} ${chain.nativeSymbol}` : null,
      };
    })
    .filter((d) => !sweep || d.strategies.length > 0)
    .sort((a, b) => Number(b.strategies.length > 0) - Number(a.strategies.length > 0));
  const saved = (book.data ?? [])
    .filter((e) => e.chain === wallet.chain)
    .map((e): Destination => ({ address: e.address, label: e.label, own: false, strategies: [], balance: null }));
  return { own, saved };
}

function DestinationPicker({
  chain,
  own,
  saved,
  value,
  onChange,
}: {
  chain: Wallet["chain"];
  own: Destination[];
  saved: Destination[];
  value: string | undefined;
  onChange: (address: string) => void;
}) {
  const t = useT();
  const id = useId();
  if (own.length + saved.length === 0) return <p className="text-sm text-muted-foreground">{t("wallets.transfer.noDestinations")}</p>;
  const groups = [
    { key: "own", title: t("wallets.transfer.ownWallets"), items: own },
    { key: "saved", title: t("wallets.transfer.addressBook"), items: saved },
  ].filter((g) => g.items.length > 0);
  return (
    <div className="flex flex-col gap-3" role="radiogroup" aria-label={t("wallets.transfer.to")}>
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1">
          <p id={`${id}-${g.key}`} className="px-3 text-xs font-medium text-muted-foreground">
            {g.title}
          </p>
          <ul className="flex flex-col gap-1" aria-labelledby={`${id}-${g.key}`}>
            {g.items.map((d) => (
              <Choice key={d.address} active={value === d.address} onClick={() => onChange(d.address)}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{d.label}</span>
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <ChainIcon chain={chain} size={12} />
                    <span className="shrink-0 font-mono">{shortMiddle(d.address, 6, 4)}</span>
                    {d.strategies.length > 0 && <span className="truncate">· {d.strategies.join(", ")}</span>}
                  </span>
                </span>
                {d.balance && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{d.balance}</span>}
              </Choice>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const STEPS = ["queuedStep", "sentStep", "confirmedStep"] as const;

/** Queued → sent → confirmed for each transfer, from its execution, with the explorer link; a failed or stuck one says why. */
function SendStatus({ wallet, sent, live, error, onClose }: { wallet: Wallet; sent: Sent[]; live: boolean; error: string | null; onClose: () => void }) {
  const t = useT();
  const tracked = useTrackedWithdrawals(
    wallet.id,
    sent.map((s) => s.queued.id),
  );
  const action = useExecutionAction();
  const current = sent.map((s) => tracked.data?.find((e) => e.id === s.queued.id) ?? s.queued);
  const done = current.filter((e) => e.status === "confirmed").length;
  return (
    <div className="flex flex-col gap-5">
      {sent.length > 1 && (
        // One operation of several assets: how many went through; each one below on its own, a failed one retried on its own.
        <p className="text-sm font-medium" aria-live="polite">
          {t("wallets.transfer.groupProgress", { done, total: sent.length })}
        </p>
      )}
      <ul className="flex flex-col divide-y">
        {sent.map((s) => {
          const ex = tracked.data?.find((e) => e.id === s.queued.id) ?? s.queued;
          const failed = TERMINAL_STATUSES.includes(ex.status) && ex.status !== "confirmed";
          const stage = ex.status === "confirmed" ? 2 : ex.status === "signed" || ex.status === "submitted" ? 1 : 0;
          const amount = BigInt(ex.amountIn);
          return (
            <li key={ex.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2">
                <TokenIcon chain={wallet.chain} asset={s.asset} symbol={s.symbol} size="sm" />
                <span className="flex-1 font-medium tabular-nums">
                  {formatUnits(amount, s.decimals, 6)} {s.symbol}
                </span>
                {ex.txHash && <Address value={ex.txHash} chain={ex.chain} kind="tx" />}
              </div>
              {failed ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-sm text-danger">
                    {t("wallets.transfer.failedAsset", { symbol: s.symbol })}{" "}
                    {ex.fundsStatus === "NOT_SENT" ? t("wallets.transfer.nothingLeft") : t("wallets.transfer.beingChecked")}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    {ex.status === "failed" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={action.isPending}
                        onClick={() => action.mutate({ id: ex.id, action: "retry" }, { onSuccess: () => void tracked.refetch() })}
                      >
                        {t("wallets.transfer.retryThis")}
                      </Button>
                    )}
                    <details className="min-w-0 flex-1 text-xs text-muted-foreground">
                      <summary className="cursor-pointer select-none">{t("wallets.card.details")}</summary>
                      <p className="mt-1 break-words [overflow-wrap:anywhere]">
                        {ex.error ?? t(`status.execution.${ex.status}`)}
                        {ex.errorDetail ? ` (${ex.errorDetail})` : ""}
                      </p>
                    </details>
                  </div>
                </div>
              ) : (
                <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-label={t("wallets.transfer.progress")}>
                  {STEPS.map((key, i) => (
                    <li
                      key={key}
                      aria-current={i === stage ? "step" : undefined}
                      className={cn("flex items-center gap-1.5", i <= stage ? "text-foreground" : "text-muted-foreground")}
                    >
                      {i > 0 && <span aria-hidden="true" className={cn("h-px w-5", i <= stage ? "bg-foreground/40" : "bg-border")} />}
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 rounded-full",
                          i < stage || stage === 2 ? "bg-success" : i === stage ? "bg-primary motion-safe:animate-pulse" : "bg-border",
                        )}
                      />
                      {t(`wallets.transfer.${key}`)}
                    </li>
                  ))}
                </ol>
              )}
              {!failed && ex.error && <p className="text-xs text-muted-foreground">{t("wallets.transfer.stillWaiting", { reason: ex.error })}</p>}
              {amount < s.amount && <p className="text-xs text-muted-foreground">{t("wallets.transfer.sentMinusFee")}</p>}
            </li>
          );
        })}
      </ul>
      {error && (
        <FieldError role="alert">
          {t("wallets.transfer.someNotQueued")} {error}
        </FieldError>
      )}
      <p className="text-sm text-muted-foreground">{live ? t("wallets.transfer.followActivity") : t("wallets.withdraw.noFundsMoved")}</p>
      <div className="flex justify-end">
        <Button onClick={onClose}>{t("common.done")}</Button>
      </div>
    </div>
  );
}

function Choice({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <li>
      <button
        type="button"
        role="radio"
        aria-checked={active}
        onClick={onClick}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:bg-muted",
          active && "bg-primary/10",
        )}
      >
        {children}
      </button>
    </li>
  );
}

/** The address shape of a chain: a first check before the server's (which also refuses zero, burn and system addresses). */
function looksLikeAddress(chain: string, address: string): boolean {
  if (chain === "solana" || chain === "solana-devnet") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}
