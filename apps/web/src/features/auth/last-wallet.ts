import type { DiscoveredWallet } from "./wallet-discovery";

/** Which wallet signed in here last, so it is offered first. Its kind and name only, never an address. */
const KEY = "diversify.signin.wallet";
/** An announced wallet's id changes on every load; its name doesn't. */
const nameOf = (w: Pick<DiscoveredWallet, "kind" | "name">) => `${w.kind}:${w.name ?? ""}`;

export function rememberWallet(wallet: DiscoveredWallet): void {
  try {
    localStorage.setItem(KEY, nameOf(wallet));
  } catch {
    // Storage blocked: every wallet is simply listed next time.
  }
}

/** The one wallet to offer as the main action: the last used one, else the only one installed. */
export function preferredWallet(wallets: readonly DiscoveredWallet[], scanning: boolean): DiscoveredWallet | null {
  let last: string | null = null;
  try {
    last = localStorage.getItem(KEY);
  } catch {
    // As above.
  }
  const known = wallets.find((w) => nameOf(w) === last);
  if (known) return known;
  // Until the scan settles, "only one" may just mean "the first one to answer".
  return !scanning && wallets.length === 1 ? wallets[0]! : null;
}
