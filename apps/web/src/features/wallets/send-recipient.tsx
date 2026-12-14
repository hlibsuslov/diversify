import { useId, useState } from "react";
import { ClipboardPasteIcon } from "lucide-react";
import { CHAINS, formatUnits, NATIVE, type Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAddressBook } from "@/hooks/use-address-book";
import { useStrategies } from "@/hooks/use-strategies";
import { useBalancesOf, usePrimaryWallets, useWallets } from "@/hooks/use-wallets";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AddressScanner, ScanButton, useCanScanQr } from "./address-scanner";
import { addressFromText, looksLikeAddress } from "./send-model";

export interface Destination {
  address: string;
  label: string;
  own: boolean;
  /** The primary wallet of this chain: where the owner said money goes back to. */
  primary: boolean;
  /** Strategies that use this wallet (own wallets only). */
  strategies: string[];
  /** What the wallet holds, for the row (own wallets only; the server knows no balance for a saved address). */
  balance: string | null;
  /** An address typed, pasted or scanned: confirmed with the master password and optionally saved. */
  isNew?: boolean;
}

/** An address the owner is entering, instead of picking one from the lists. */
export interface NewAddress {
  on: boolean;
  address: string;
  saveAs: string;
  password: string;
}

/**
 * Where funds may go, as the server allows it: another enabled wallet on this chain whose key is held here (the primary one,
 * then strategy wallets first), or a saved address on this chain. A typed address is allowed too but is confirmed apart. A sweep
 * moves money to where it is invested, so it offers only strategy wallets among your own, never another wallet no strategy uses.
 */
export function useDestinations(wallet: Wallet, sweep: boolean): { own: Destination[]; saved: Destination[] } {
  const wallets = useWallets();
  const book = useAddressBook();
  const strategies = useStrategies();
  const primary = usePrimaryWallets()
    .data?.primary.find((p) => p.chain === wallet.chain)
    ?.address.toLowerCase();
  const others = (wallets.data ?? []).filter((w) => w.chain === wallet.chain && w.enabled && w.id !== wallet.id && w.hasKey && w.keySource !== "watch");
  const balances = useBalancesOf(others.map((w) => w.id));
  const chain = CHAINS[wallet.chain];
  const rank = (d: Destination) => (d.primary ? 2 : d.strategies.length > 0 ? 1 : 0);
  const own = others
    .map((w, i): Destination => {
      const held = balances[i]?.data;
      const usd = held?.some((b) => b.usdValue !== null) ? held.reduce((n, b) => n + (b.usdValue ?? 0), 0) : null;
      const coin = held?.find((b) => b.asset === NATIVE);
      return {
        address: w.address,
        label: w.label,
        own: true,
        primary: w.address.toLowerCase() === primary,
        strategies: (strategies.data ?? []).filter((s) => s.walletId === w.id).map((s) => s.name),
        balance: usd !== null ? formatUsd(usd) : coin ? `${formatUnits(coin.amount, coin.decimals, 6)} ${chain.nativeSymbol}` : null,
      };
    })
    .filter((d) => !sweep || d.strategies.length > 0)
    .sort((a, b) => rank(b) - rank(a));
  const saved = (book.data ?? [])
    .filter((e) => e.chain === wallet.chain)
    .map((e): Destination => ({ address: e.address, label: e.label, own: false, primary: e.address.toLowerCase() === primary, strategies: [], balance: null }));
  return { own, saved };
}

interface Props {
  wallet: Wallet;
  sweep: boolean;
  own: Destination[];
  saved: Destination[];
  /** The listed destination picked, if any. */
  value: string | undefined;
  onPick: (address: string) => void;
  newAddress: NewAddress;
  onNewAddress: (patch: Partial<NewAddress>) => void;
  /** Why the typed address can't be used. */
  problem: "format" | "self" | null;
  /** The listed destination that holds the typed address, when it is one the owner already has. */
  known: Destination | undefined;
}

/** Step "To": a wallet of yours or a saved address, never chosen for the owner; or another address, pasted, scanned or typed. */
export function SendRecipient({ wallet, sweep, own, saved, value, onPick, newAddress, onNewAddress, problem, known }: Props) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const canScan = useCanScanQr();
  const [scanning, setScanning] = useState(false);
  const [pasteFailed, setPasteFailed] = useState(false);

  async function paste() {
    setPasteFailed(false);
    try {
      const text = (await navigator.clipboard.readText()).trim();
      onNewAddress({ address: addressFromText(wallet.chain, text) ?? text });
    } catch {
      setPasteFailed(true);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t("wallets.transfer.recipientHint")}</p>
      <DestinationPicker chain={wallet.chain} own={own} saved={saved} value={newAddress.on ? undefined : value} onChange={(a) => onPick(a)} />
      {!sweep && (
        <div className="flex flex-col gap-2">
          <Button variant="link" size="sm" className="self-start px-0" aria-expanded={newAddress.on} onClick={() => onNewAddress({ on: !newAddress.on })}>
            {newAddress.on ? t("wallets.transfer.useListed") : t("wallets.transfer.anotherAddress")}
          </Button>
          {newAddress.on && (
            <div className="flex flex-col gap-2 rounded-lg border p-3">
              <Input
                value={newAddress.address}
                onChange={(ev) => onNewAddress({ address: ev.target.value })}
                placeholder={t("wallets.transfer.addressPlaceholder", { chain: chain.name })}
                aria-label={t("wallets.transfer.newAddress")}
                aria-invalid={problem !== null}
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" aria-label={t("wallets.transfer.pasteAria")} onClick={() => void paste()}>
                  <ClipboardPasteIcon data-icon="inline-start" />
                  {t("wallets.transfer.paste")}
                </Button>
                {canScan && !scanning && <ScanButton onClick={() => setScanning(true)} />}
              </div>
              {pasteFailed && <FieldError role="alert">{t("wallets.transfer.pasteFailed")}</FieldError>}
              {scanning && (
                <AddressScanner
                  chain={wallet.chain}
                  onScan={(address) => {
                    onNewAddress({ address });
                    setScanning(false);
                  }}
                  onStop={() => setScanning(false)}
                />
              )}
              {problem && (
                <FieldError role="alert">
                  {t(problem === "self" ? "wallets.transfer.selfAddress" : "wallets.transfer.badAddress", { chain: chain.name })}
                </FieldError>
              )}
              {known && !problem && <p className="text-xs text-muted-foreground">{t("wallets.transfer.knownAddress", { label: known.label })}</p>}
              <p className="text-xs text-muted-foreground">{t("wallets.transfer.newAddressNote", { chain: chain.name })}</p>
              {!known && (
                <Input
                  value={newAddress.saveAs}
                  onChange={(ev) => onNewAddress({ saveAs: ev.target.value })}
                  placeholder={t("wallets.transfer.saveAs")}
                  aria-label={t("wallets.transfer.saveAs")}
                  maxLength={64}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** What is wrong with a typed address: its shape, or that it is the sending wallet itself. */
export function addressProblem(wallet: Wallet, address: string): "format" | "self" | null {
  if (!address) return null;
  if (!looksLikeAddress(wallet.chain, address)) return "format";
  return address.toLowerCase() === wallet.address.toLowerCase() ? "self" : null;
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
              <li key={d.address}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={value === d.address}
                  onClick={() => onChange(d.address)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                    value === d.address && "bg-primary/10",
                  )}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium">{d.label}</span>
                      {d.primary && <Badge variant="success">{t("wallets.transfer.primaryTag")}</Badge>}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <ChainIcon chain={chain} size={12} />
                      <span className="shrink-0 font-mono">{shortMiddle(d.address, 6, 4)}</span>
                      {d.strategies.length > 0 && <span className="truncate">· {d.strategies.join(", ")}</span>}
                    </span>
                  </span>
                  {d.balance && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{d.balance}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
