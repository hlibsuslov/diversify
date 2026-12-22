/**
 * Finds the wallets installed in this browser. No wallet SDK and no request to any third-party site.
 *  - Ethereum and BNB Chain: EIP-6963. Each wallet announces a name, an icon (data URI) and its own EIP-1193 provider.
 *  - Solana: the Wallet Standard registry. Wallets register on `wallet-standard:register-wallet` / `app-ready`
 *    (and the older `navigator.wallets` array) with a name, an icon (data URI) and connect / signMessage features.
 *  - Fallback: `window.ethereum`, `window.phantom.solana` / `window.solana` when a wallet announces nothing.
 */
import { useSyncExternalStore } from "react";

export type WalletKind = "evm" | "solana";

interface WalletBase {
  id: string;
  /** Null for an unnamed injected provider: the screen shows a generic label. */
  name: string | null;
  /** The wallet's own icon as a data URI, or null (a bundled fallback or a generic icon is shown then). */
  icon: string | null;
}

export interface EvmWallet extends WalletBase {
  kind: "evm";
  provider: Eip1193Provider;
}

export interface SolanaSession {
  address: string;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}

export interface SolanaWallet extends WalletBase {
  kind: "solana";
  /** `fresh` makes the wallet ask again instead of silently returning the account the site already has. Null: no account. */
  connect(opts: { fresh: boolean }): Promise<SolanaSession | null>;
}

export type DiscoveredWallet = EvmWallet | SolanaWallet;

export interface WalletScan {
  wallets: readonly DiscoveredWallet[];
  /** True for a moment after load, while wallets are still announcing. Avoids flashing "no wallet found". */
  scanning: boolean;
}

// ---------- Helpers ----------

/** Only data URIs are shown, so a wallet can never make the page fetch an image from another site. */
const DATA_IMAGE = /^data:image\/(?:png|svg\+xml|webp|gif|jpe?g|avif)[;,]/i;
const safeIcon = (value: unknown): string | null => (typeof value === "string" && value.length <= 300_000 && DATA_IMAGE.test(value) ? value : null);
const cleanName = (value: string) => value.trim().slice(0, 40);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isProvider = (value: unknown): value is Eip1193Provider => isRecord(value) && typeof value.request === "function";

// ---------- Wallet Standard shapes (only what sign-in needs) ----------

interface StandardAccount {
  address: string;
  chains?: readonly string[];
}
interface StandardWallet {
  name: string;
  icon?: string;
  chains?: readonly string[];
  accounts?: readonly StandardAccount[];
  features?: Readonly<Record<string, unknown>>;
}
interface StandardConnect {
  connect(): Promise<{ accounts: readonly StandardAccount[] }>;
}
interface StandardDisconnect {
  disconnect(): Promise<void>;
}
interface StandardSignMessage {
  signMessage(...inputs: { account: StandardAccount; message: Uint8Array }[]): Promise<readonly { signature: Uint8Array }[]>;
}
interface StandardApi {
  register(...wallets: StandardWallet[]): () => void;
}

const isSolanaChain = (chain: string) => chain.startsWith("solana:");

function fromStandard(wallet: StandardWallet): SolanaWallet | null {
  const features = wallet.features ?? {};
  const connect = features["standard:connect"] as StandardConnect | undefined;
  const signer = features["solana:signMessage"] as StandardSignMessage | undefined;
  const disconnect = features["standard:disconnect"] as StandardDisconnect | undefined;
  if (typeof wallet.name !== "string" || !connect?.connect || !signer?.signMessage || !(wallet.chains ?? []).some(isSolanaChain)) return null;
  const onSolana = (a: StandardAccount) => (a.chains ?? []).some(isSolanaChain);
  return {
    id: `solana:${wallet.name}`,
    kind: "solana",
    name: cleanName(wallet.name),
    icon: safeIcon(wallet.icon),
    async connect({ fresh }) {
      if (fresh) await disconnect?.disconnect().catch(() => undefined);
      const { accounts } = await connect.connect();
      const account = accounts.find(onSolana) ?? wallet.accounts?.find(onSolana) ?? accounts[0];
      if (!account) return null;
      return {
        address: account.address,
        async signMessage(message) {
          const [signed] = await signer.signMessage({ account, message });
          // Without a message: the sign-in screen has its own words for a wallet that said nothing.
          if (!signed) throw new Error();
          return signed.signature;
        },
      };
    },
  };
}

function injectedSolana(): SolanaWallet | null {
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider) return null;
  const flags = provider as unknown as Record<string, unknown>;
  const name = flags.isPhantom || window.phantom?.solana ? "Phantom" : flags.isSolflare ? "Solflare" : flags.isBackpack ? "Backpack" : null;
  return {
    id: "solana:injected",
    kind: "solana",
    name,
    icon: null,
    async connect({ fresh }) {
      // A site that is already connected gets the same account back silently; disconnecting makes the wallet ask again.
      if (fresh) await provider.disconnect?.().catch(() => undefined);
      const connected = await provider.connect();
      const key = connected?.publicKey ?? provider.publicKey;
      if (!key) return null;
      return {
        address: key.toString(),
        async signMessage(message) {
          const signed = await provider.signMessage(message, "utf8");
          return signed instanceof Uint8Array ? signed : signed.signature;
        },
      };
    },
  };
}

function injectedEvm(): EvmWallet | null {
  const provider = window.ethereum;
  if (!provider) return null;
  const flags = provider as unknown as Record<string, unknown>;
  // Several wallets claim isMetaMask for compatibility, so the specific flags come first.
  const name = flags.isRabby
    ? "Rabby"
    : flags.isPhantom
      ? "Phantom"
      : flags.isCoinbaseWallet
        ? "Coinbase Wallet"
        : flags.isBraveWallet
          ? "Brave Wallet"
          : flags.isMetaMask
            ? "MetaMask"
            : null;
  return { id: "evm:injected", kind: "evm", name, icon: null, provider };
}

// ---------- Registry ----------

const SETTLE_MS = 300;

const evmFound = new Map<string, EvmWallet>();
const solanaFound = new Map<StandardWallet, SolanaWallet>();
const listeners = new Set<() => void>();
let settled = false;
let started = false;
let scan: WalletScan = { wallets: [], scanning: true };

const byName = (a: DiscoveredWallet, b: DiscoveredWallet) => (a.name ?? "~").localeCompare(b.name ?? "~");

function publish() {
  const evm = [...evmFound.values()];
  const solana = [...solanaFound.values()];
  // Injected globals only matter when nothing announced itself, and only once the announcements had time to arrive.
  if (settled && evm.length === 0) {
    const injected = injectedEvm();
    if (injected) evm.push(injected);
  }
  if (settled && solana.length === 0) {
    const injected = injectedSolana();
    if (injected) solana.push(injected);
  }
  scan = { wallets: [...evm.sort(byName), ...solana.sort(byName)], scanning: !settled };
  for (const listener of listeners) listener();
}

function onAnnounce(event: Event) {
  const detail = (event as CustomEvent<unknown>).detail;
  if (!isRecord(detail) || !isRecord(detail.info) || !isProvider(detail.provider)) return;
  const { uuid, name, icon } = detail.info;
  if (typeof uuid !== "string" || typeof name !== "string") return;
  evmFound.set(uuid, { id: `evm:${uuid}`, kind: "evm", name: cleanName(name), icon: safeIcon(icon), provider: detail.provider });
  publish();
}

function registerStandard(...wallets: StandardWallet[]): () => void {
  for (const wallet of wallets) {
    const adapted = isRecord(wallet) ? fromStandard(wallet) : null;
    if (adapted) solanaFound.set(wallet, adapted);
  }
  publish();
  return () => {
    for (const wallet of wallets) solanaFound.delete(wallet);
    publish();
  };
}

function startWalletStandard() {
  const api: StandardApi = Object.freeze({ register: registerStandard });
  const handle = (callback: unknown) => {
    if (typeof callback !== "function") return;
    try {
      callback(api);
    } catch {
      // A broken wallet must not stop the others from registering.
    }
  };
  // Wallets that load after this page announce themselves; the ones that loaded before wait for app-ready.
  window.addEventListener("wallet-standard:register-wallet", (event) => handle((event as CustomEvent<unknown>).detail));
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  // Older wallets push callbacks into navigator.wallets instead.
  try {
    const queue = navigator.wallets ?? [];
    for (const callback of [...queue]) handle(callback);
    queue.push = (...callbacks: unknown[]) => {
      for (const callback of callbacks) handle(callback);
      return queue.length;
    };
    navigator.wallets = queue;
  } catch {
    // navigator.wallets can be locked by another script; the modern channel still works.
  }
}

/** Idempotent. Runs when this module loads, so wallets have announced themselves by the time a screen asks. */
function startDiscovery() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  startWalletStandard();
  setTimeout(() => {
    settled = true;
    publish();
  }, SETTLE_MS);
  publish();
}

startDiscovery();

function subscribe(listener: () => void) {
  startDiscovery();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getSnapshot = () => scan;

/** The installed wallets, kept up to date as late wallets announce themselves. */
export function useWalletScan(): WalletScan {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Non-reactive peek for code outside React. */
export const discoveredWallets = (): readonly DiscoveredWallet[] => scan.wallets;
