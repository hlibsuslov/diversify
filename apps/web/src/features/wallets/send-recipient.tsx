import { useId, useState } from "react";
import { CheckIcon, ClipboardPasteIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, formatUnits, NATIVE, type ChainKey, type DestinationIcon, type Wallet } from "@diversify/shared";
import { AddressBlock } from "@/components/common/address-block";
import { ChainIcon } from "@/components/common/chain-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { useAddressBook } from "@/hooks/use-address-book";
import { useStrategies } from "@/hooks/use-strategies";
import { useBalancesOf, usePrimaryWallets, useWallets } from "@/hooks/use-wallets";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AddressScanner, ScanButton, useCanScanQr } from "./address-scanner";
import { addressFromText, lacksChecksum, linkChainId, otherFamily, type AddressProblem } from "./send-model";
import { usesWallet } from "./wallet-groups";

export interface Destination {
  address: string;
  label: string;
  own: boolean;
  /** Own wallets only. */
  walletId?: string;
  /** The primary wallet of this chain: where the owner said money goes back to. */
  primary: boolean;
  /** Strategies that use this wallet (own wallets only). */
  strategies: string[];
  /** What the wallet holds, for the row (own wallets only; the server knows no balance for a saved address). */
  balance: string | null;
  /** An address typed, pasted or scanned: confirmed with the master password and optionally saved. */
  isNew?: boolean;
  /** The icon the owner gave a saved address. */
  icon?: DestinationIcon | undefined;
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
  // A sweep goes where a strategy takes deposits; a lane wallet only counts stablecoins sent to it.
  const takesDeposits = new Set((strategies.data ?? []).map((s) => s.walletId));
  const others = (wallets.data ?? []).filter(
    (w) => w.chain === wallet.chain && w.enabled && w.id !== wallet.id && w.hasKey && w.keySource !== "watch" && (!sweep || takesDeposits.has(w.id)),
  );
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
        walletId: w.id,
        primary: w.address.toLowerCase() === primary,
        strategies: (strategies.data ?? []).filter((s) => usesWallet(s, w.id)).map((s) => s.name),
        balance: usd !== null ? formatUsd(usd) : coin ? `${formatUnits(coin.amount, coin.decimals, 6)} ${chain.nativeSymbol}` : null,
      };
    })
    .sort((a, b) => rank(b) - rank(a));
  const saved = (book.data ?? [])
    .filter((e) => e.chain === wallet.chain)
    .map(
      (e): Destination => ({
        address: e.address,
        label: e.label,
        own: false,
        primary: e.address.toLowerCase() === primary,
        strategies: [],
        balance: null,
        icon: e.icon,
      }),
    );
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
  problem: AddressProblem | null;
  /** The listed destination that holds the typed address, when it is one the owner already has. */
  known: Destination | undefined;
}

/** Step "To": a wallet of yours or a saved address, never chosen for the owner; or another address, pasted, scanned or typed. */
export function SendRecipient({ wallet, sweep, own, saved, value, onPick, newAddress, onNewAddress, problem, known }: Props) {
  const t = useT();
  const id = useId();
  const chain = CHAINS[wallet.chain];
  const canScan = useCanScanQr();
  const [scanning, setScanning] = useState(false);
  const [pasteFailed, setPasteFailed] = useState(false);
  // Where a pasted address came from when it was not pasted bare: a payment link, maybe for another network. Typing clears it.
  const [link, setLink] = useState<{ chainId: number | null } | null>(null);
  const typed = newAddress.address.trim();
  const otherChain = link?.chainId != null && link.chainId !== chain.evmChainId ? link.chainId : null;
  const sameName = newAddress.saveAs.trim() && saved.some((d) => d.label.trim().toLowerCase() === newAddress.saveAs.trim().toLowerCase());

  async function paste() {
    setPasteFailed(false);
    try {
      // Only the whitespace around it is dropped; a payment link gives up its address, and the field says so.
      const text = (await navigator.clipboard.readText()).trim();
      const address = addressFromText(wallet.chain, text);
      setLink(address && address !== text ? { chainId: linkChainId(text) } : null);
      onNewAddress({ address: address ?? text });
    } catch {
      setPasteFailed(true);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <DestinationPicker chain={wallet.chain} own={own} saved={saved} value={newAddress.on ? undefined : value} onChange={(a) => onPick(a)} />
      {!sweep && (
        <div className="flex flex-col gap-2">
          <Button
            variant="link"
            size="sm"
            className="h-auto self-start px-0 py-1 text-left whitespace-normal"
            aria-expanded={newAddress.on}
            onClick={() => onNewAddress({ on: !newAddress.on })}
          >
            {newAddress.on ? t("wallets.transfer.useListed") : t("wallets.transfer.anotherAddress")}
          </Button>
          {newAddress.on && (
            <div className="flex flex-col gap-4 rounded-xl border p-3 sm:p-4">
              <Field>
                <FieldLabel htmlFor={`${id}-address`}>{t("wallets.transfer.addressLabel", { chain: chain.name })}</FieldLabel>
                <InputGroup size="xl">
                  <InputGroupInput
                    id={`${id}-address`}
                    value={newAddress.address}
                    onChange={(ev) => {
                      setLink(null);
                      onNewAddress({ address: ev.target.value });
                    }}
                    aria-invalid={problem !== null}
                    aria-describedby={`${id}-address-state`}
                    className="font-mono text-[13px] md:text-[13px]"
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton size="sm" aria-label={t("wallets.transfer.pasteAria")} onClick={() => void paste()}>
                      <ClipboardPasteIcon />
                      <span className="max-[380px]:sr-only">{t("wallets.transfer.paste")}</span>
                    </InputGroupButton>
                    {canScan && !scanning && <ScanButton onClick={() => setScanning(true)} />}
                  </InputGroupAddon>
                </InputGroup>
                <div id={`${id}-address-state`} className="flex flex-col gap-1.5">
                  <AddressState chain={wallet.chain} address={typed} problem={problem} known={known} />
                  {pasteFailed && <FieldError role="alert">{t("wallets.transfer.pasteFailed")}</FieldError>}
                  {link && !problem && (
                    <p className={cn("text-sm", otherChain ? "text-warning" : "text-muted-foreground")}>
                      {otherChain ? t("wallets.transfer.linkOtherNetwork", { id: otherChain }) : t("wallets.transfer.fromLink")}
                    </p>
                  )}
                </div>
              </Field>
              {scanning && (
                <AddressScanner
                  chain={wallet.chain}
                  onScan={(address) => {
                    setLink(null);
                    onNewAddress({ address });
                    setScanning(false);
                  }}
                  onStop={() => setScanning(false)}
                />
              )}
              {typed && !problem && <AddressBlock address={typed} chain={wallet.chain} verify actions={false} className="rounded-lg bg-muted/50 px-3 py-1.5" />}
              {!known && (
                <Field>
                  <FieldLabel htmlFor={`${id}-save`}>{t("wallets.transfer.saveAs")}</FieldLabel>
                  <Input
                    id={`${id}-save`}
                    size="xl"
                    value={newAddress.saveAs}
                    onChange={(ev) => onNewAddress({ saveAs: ev.target.value })}
                    maxLength={64}
                    autoComplete="off"
                  />
                  {sameName && <FieldDescription>{t("wallets.transfer.sameName")}</FieldDescription>}
                </Field>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const PROBLEM_TEXT: Record<AddressProblem, MessageKey> = {
  format: "wallets.transfer.badAddress",
  network: "wallets.transfer.otherNetwork",
  checksum: "addressCheck.checksumBad",
  self: "wallets.transfer.selfAddress",
};

/**
 * The result of the local check in one line: why the address is refused, or that it is one of yours, or valid and new (with
 * a warning when it has no checksum). Before anything is typed, the one hint: which network, and that a transfer is final.
 */
function AddressState({
  chain,
  address,
  problem,
  known,
}: {
  chain: ChainKey;
  address: string;
  problem: AddressProblem | null;
  known: Destination | undefined;
}) {
  const t = useT();
  const name = CHAINS[chain].name;
  if (!address) return <FieldDescription>{t("wallets.transfer.addressHint", { chain: name })}</FieldDescription>;
  if (problem) {
    return <FieldError role="alert">{t(PROBLEM_TEXT[problem], { chain: name, family: otherFamily(chain, address) ?? "" })}</FieldError>;
  }
  const unchecked = lacksChecksum(chain, address);
  return (
    <p role="status" className={cn("flex items-start gap-1.5 text-sm", unchecked ? "text-warning" : "text-muted-foreground")}>
      {unchecked ? (
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
      )}
      {known
        ? t("wallets.transfer.knownAddress", { label: known.label })
        : unchecked
          ? t("wallets.transfer.noChecksum")
          : t("wallets.transfer.validNew", { chain: name })}
    </p>
  );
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
                  <DestinationAvatar label={d.label} icon={d.icon} size="md" />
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
