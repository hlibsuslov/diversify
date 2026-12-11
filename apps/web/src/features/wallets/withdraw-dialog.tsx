import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CHAINS, formatUnits, NATIVE, parseUnits, type Wallet } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { useAddressBook } from "@/hooks/use-address-book";
import { useSettings } from "@/hooks/use-settings";
import { useWalletBalances, useWallets, useWithdraw } from "@/hooks/use-wallets";
import { formatUsd, normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** "All tokens" sends every token the wallet holds, keeping the chain coin for fees. */
const ALL = "__all__";

interface Destination {
  address: string;
  label: string;
  own: boolean;
}

/** Move funds from one wallet: to a saved address or to another of your wallets, one token or all of them, with a confirm step. */
export function WithdrawDialog({ wallet, initialTo, onClose }: { wallet: Wallet | null; initialTo?: string | undefined; onClose: () => void }) {
  const t = useT();
  return (
    <Modal open={wallet !== null} onOpenChange={(o) => !o && onClose()} size="sm" title={wallet ? t("wallets.transfer.title", { label: wallet.label }) : ""}>
      {wallet && <TransferForm key={`${wallet.id}:${initialTo ?? ""}`} wallet={wallet} initialTo={initialTo} onClose={onClose} />}
    </Modal>
  );
}

function TransferForm({ wallet, initialTo, onClose }: { wallet: Wallet; initialTo: string | undefined; onClose: () => void }) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const balances = useWalletBalances(wallet.id);
  const wallets = useWallets();
  const book = useAddressBook();
  const settings = useSettings();
  const withdraw = useWithdraw();
  const live = settings.data?.tradingMode === "live";

  const tokens = (balances.data ?? []).filter((b) => b.asset !== NATIVE && b.amount !== "0");
  const native = (balances.data ?? []).find((b) => b.asset === NATIVE);
  const [asset, setAsset] = useState<string>(tokens.length > 1 ? ALL : (tokens[0]?.asset ?? NATIVE));
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState(initialTo ?? "");
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [error, setError] = useState<string | null>(null);

  const destinations = useMemo<Destination[]>(() => {
    const own = (wallets.data ?? [])
      .filter((w) => w.chain === wallet.chain && w.enabled && w.id !== wallet.id)
      .map((w) => ({ address: w.address, label: w.label, own: true }));
    const saved = (book.data ?? []).filter((e) => e.chain === wallet.chain).map((e) => ({ address: e.address, label: e.label, own: false }));
    return [...saved, ...own];
  }, [wallets.data, book.data, wallet]);
  const dest = destinations.find((d) => d.address.toLowerCase() === to.toLowerCase());

  const selected = asset === ALL ? null : asset === NATIVE ? native : tokens.find((b) => b.asset === asset);
  // What will be sent: one row per token, amounts in base units.
  const plan: { asset: string; symbol: string; decimals: number; amount: bigint; usd: number | null }[] = useMemo(() => {
    if (asset === ALL) return tokens.map((b) => ({ asset: b.asset, symbol: b.symbol, decimals: b.decimals, amount: BigInt(b.amount), usd: b.usdValue }));
    if (!selected) return [];
    let base = 0n;
    try {
      base = parseUnits(normalizeDecimal(amount || "0"), selected.decimals);
    } catch {
      base = -1n;
    }
    return [{ asset: selected.asset, symbol: selected.symbol, decimals: selected.decimals, amount: base, usd: null }];
  }, [asset, amount, selected, tokens]);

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
    }
    setStep("confirm");
  }

  async function send() {
    setError(null);
    let sent = 0;
    for (const p of plan) {
      try {
        await withdraw.mutateAsync({ walletId: wallet.id, asset: p.asset, amount: p.amount.toString(), to: dest!.address });
        sent++;
      } catch (err) {
        setError(`${p.symbol}: ${err instanceof Error ? err.message : t("wallets.withdraw.failed")}`);
        break;
      }
    }
    if (sent > 0) {
      toast.success(t.plural("wallets.transfer.queued", sent), {
        description: live ? t("wallets.transfer.followActivity") : t("wallets.withdraw.noFundsMoved"),
      });
      if (sent === plan.length) onClose();
    }
  }

  if (step === "confirm" && dest) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">{t("wallets.transfer.to")}</p>
          <p className="font-medium">
            {dest.label} {dest.own && <span className="text-xs font-normal text-muted-foreground">· {t("wallets.transfer.yourWallet")}</span>}
          </p>
          <p className="font-mono text-xs break-all text-muted-foreground">{dest.address}</p>
        </div>
        <ul className="flex flex-col divide-y">
          {plan.map((p) => (
            <li key={p.asset} className="flex items-center gap-3 py-2.5">
              <TokenIcon chain={wallet.chain} asset={p.asset} symbol={p.symbol} size="sm" />
              <span className="flex-1 font-medium">{p.symbol}</span>
              <span className="tabular-nums">{formatUnits(p.amount, p.decimals, 6)}</span>
              {p.usd !== null && <span className="w-20 text-right text-xs text-muted-foreground tabular-nums">{formatUsd(p.usd)}</span>}
            </li>
          ))}
        </ul>
        {solanaRent > 0 && !dest.own && <p className="text-sm text-muted-foreground">{t("wallets.transfer.rentNote", { sol: solanaRent.toFixed(3) })}</p>}
        <p className={cn("text-sm", live ? "text-destructive" : "text-muted-foreground")}>{live ? t("wallets.withdraw.live") : t("wallets.withdraw.paper")}</p>
        {error && <FieldError role="alert">{error}</FieldError>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setStep("form")} disabled={withdraw.isPending}>
            {t("wallets.transfer.back")}
          </Button>
          <Button variant={live ? "destructive" : "default"} onClick={() => void send()} disabled={withdraw.isPending}>
            {withdraw.isPending && <Spinner data-icon="inline-start" />}
            {t("wallets.transfer.confirm")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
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
          <InputGroup>
            <InputGroupInput
              id="transfer-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.0"
              autoComplete="off"
              className="tabular-nums"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton onClick={() => setAmount(formatUnits(selected.amount, selected.decimals, selected.decimals).replace(/,/g, ""))}>
                {t("wallets.withdraw.max")}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          {asset === NATIVE && <FieldDescription>{t("wallets.withdraw.keepForFees", { symbol: chain.nativeSymbol })}</FieldDescription>}
        </Field>
      )}

      <Field>
        <FieldLabel>{t("wallets.transfer.to")}</FieldLabel>
        {destinations.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("wallets.transfer.noDestinations")}</p>
        ) : (
          <ul className="flex flex-col gap-1" role="radiogroup" aria-label={t("wallets.transfer.to")}>
            {destinations.map((d) => (
              <Choice key={d.address} active={dest?.address === d.address} onClick={() => setTo(d.address)}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{d.label}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{shortMiddle(d.address, 6, 6)}</span>
                </span>
                <span className="text-xs text-muted-foreground">{d.own ? t("wallets.transfer.yourWallet") : t("wallets.transfer.saved")}</span>
              </Choice>
            ))}
          </ul>
        )}
      </Field>

      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={review} disabled={!dest || (selected !== null && selected !== undefined && !amount)}>
          {t("wallets.transfer.review")}
        </Button>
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
