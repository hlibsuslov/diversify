/** Minimal shapes of the injected browser wallets. No wallet SDK is bundled. */

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

interface SolanaPublicKey {
  toString(): string;
}

interface SolanaInjectedProvider {
  publicKey?: SolanaPublicKey | null;
  connect(): Promise<{ publicKey?: SolanaPublicKey } | undefined>;
  disconnect?(): Promise<void>;
  signMessage(message: Uint8Array, display?: "utf8" | "hex"): Promise<{ signature: Uint8Array } | Uint8Array>;
}

interface Window {
  ethereum?: Eip1193Provider;
  solana?: SolanaInjectedProvider;
  phantom?: { solana?: SolanaInjectedProvider };
}

/** Wallet Standard's first, array-based registration channel: wallets push `({ register }) => ...` callbacks. */
interface Navigator {
  wallets?: unknown[];
}
