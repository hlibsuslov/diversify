import { CHAINS, normalizeAsset, type AddressFamily, type ChainKey, type DeliveryPolicy, type Destination } from "@diversify/shared";
import type { DeliveryMode } from "../chains/types.ts";
import type { ExecutionRow, WalletRow } from "../db/store.ts";

const POLICIES: readonly DeliveryPolicy[] = ["forward", "direct_or_defer", "direct_or_forward"];

/** The policy an execution was planned with. Anything planned before policies existed (no value) is the original behaviour: forward. */
export function deliveryPolicyOf(e: Pick<ExecutionRow, "params">): DeliveryPolicy {
  const p = e.params.delivery;
  return POLICIES.includes(p as DeliveryPolicy) ? (p as DeliveryPolicy) : "forward";
}

export interface DeliveryChoice {
  /** What the engine tries first. `direct` can still fall back (see Executor.prepareBuy) when the driver can't prove the route. */
  mode: DeliveryMode;
  policy: DeliveryPolicy;
}

/**
 * How the output of one buy should reach its recipient (`e.toAddress`, fixed when the buy was planned). Pure: no network.
 *
 * - none: no recipient (hold), the recipient is the wallet itself (A = B), a gas top-up (always lands on the wallet) or anything that isn't a buy.
 * - forward: the policy says so (the default of every stored strategy), or the wallet is a contract vault. A vault pays out only
 *   through its own forward route: its swap needs the output to land in the vault so its balance checks (TWAP, minOut) hold.
 * - direct: the swap itself pays the recipient. The driver may still refuse (DirectUnsupportedError); the policy then decides.
 */
export function chooseDelivery(
  e: Pick<ExecutionRow, "kind" | "toAddress" | "chain" | "params">,
  wallet: Pick<WalletRow, "address">,
  isVault: boolean,
): DeliveryChoice {
  const policy = deliveryPolicyOf(e);
  if ((e.kind !== "auto_buy" && e.kind !== "manual_buy") || !e.toAddress) return { mode: "none", policy };
  if (sameAddress(e.chain, e.toAddress, wallet.address)) return { mode: "none", policy };
  if (isVault || policy === "forward") return { mode: "forward", policy };
  return { mode: "direct", policy };
}

/**
 * How many sends of its output one buy pays for, as its fee is checked: a forward always sends; a direct buy whose policy falls back
 * to forwarding may (when no route pays the recipient), so it is counted with the send it may need; a direct-or-defer buy never sends.
 */
export function plannedTransfers(destination: { mode: string; delivery?: string | undefined }): number {
  if (destination.mode !== "forward") return 0;
  return destination.delivery === "direct_or_defer" ? 0 : 1;
}

/**
 * The most extra transactions a batch can sign to open the recipient's token account before a direct buy (Solana: one per bought
 * token whose associated account the recipient doesn't have yet). A plan can't know which exist without reading the chain.
 */
export function accountSetupTransactions(chain: ChainKey, mode: DeliveryMode, legCount: number): number {
  return CHAINS[chain].kind === "solana" && mode === "direct" ? legCount : 0;
}

export function sameAddress(chain: ChainKey, a: string, b: string): boolean {
  return normalizeAsset(chain, a) === normalizeAsset(chain, b);
}

/** Whether two destinations of a strategy whose own chain is `home` send to the same addresses under the same policy. */
export function sameDestination(home: ChainKey, a: Destination, b: Destination): boolean {
  if (a.mode !== "forward" || b.mode !== "forward") return a.mode === b.mode;
  // The other families' addresses are compared as their own family writes them (an EVM address is case-insensitive).
  const sameOther = (family: AddressFamily, chain: ChainKey) => {
    const [x, y] = [a.family?.[family], b.family?.[family]];
    return x === undefined || y === undefined ? x === y : sameAddress(chain, x, y);
  };
  return a.delivery === b.delivery && sameAddress(home, a.address, b.address) && sameOther("evm", "ethereum") && sameOther("solana", "solana");
}

export function shortAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
