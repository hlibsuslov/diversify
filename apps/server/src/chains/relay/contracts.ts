import { CHAIN_STABLES, normalizeAsset } from "@diversify/shared";
import { PROGRAMS } from "../solana/swap-guard.ts";

/**
 * What the Relay adapter is allowed to touch, pinned in code. A Relay answer is untrusted input (AGENTS.md, money rule 4): the
 * checks in checks.ts compare it with these constants and with what we asked for, never with what the answer says about itself.
 *
 * Only stablecoins move (CHAIN_STABLES) and only between Ethereum, BNB Smart Chain and Solana.
 *
 * Sources, read 2026-12-18:
 *  - Relay's chain list, `GET https://api.relay.link/chains`: per chain `protocol.v2.depository` (and, on Solana,
 *    `protocol.v2.depositoryVault`), `contracts.erc20Router` and `contracts["v3"]`, `erc20Currencies[].decimals`. Relay's docs name this
 *    endpoint as the canonical source of depository addresses (docs.relay.link/references/protocol/addresses: "fetched live from the
 *    Chains API"; docs.relay.link/references/api/api_core_concepts/input-validation: "the canonical depository address per chain").
 *  - docs.relay.link/references/api/api_resources/contract-addresses: the router versions (v3, v3.2), same addresses as `/chains`.
 *  - On-chain, same day, public RPC: the EVM depository has 8,628 bytes of code on both chains; the Solana program is executable
 *    (owner BPFLoaderUpgradeable, so it is upgradeable: pinning it pins the address, not the code) and the vault is a System-owned
 *    PDA; decimals() of the four EVM stablecoins and the mint accounts of the two Solana ones.
 */

export const RELAY_CHAINS = ["ethereum", "bsc", "solana"] as const;
export type RelayChain = (typeof RELAY_CHAINS)[number];

export interface RelayChainInfo {
  family: "evm" | "svm";
  /** The chain id Relay's API takes: the EVM chain id, or Relay's own id for Solana. */
  relayChainId: number;
  /** The id the settlement protocol writes into an order (`protocol.v2.chainId` of /chains). */
  protocolChainId: string;
}

export const RELAY_CHAIN_INFO: Record<RelayChain, RelayChainInfo> = {
  ethereum: { family: "evm", relayChainId: 1, protocolChainId: "ethereum" },
  bsc: { family: "evm", relayChainId: 56, protocolChainId: "bnb" },
  solana: { family: "svm", relayChainId: 792703809, protocolChainId: "solana" },
};

/**
 * Relay's EVM Depository (`protocol.v2.depository`): the one contract a deposit goes to and an ERC-20 approval names. Cross-chain
 * stablecoin quotes today are `approve(depository, amount)` then `depositErc20(depositor, token, amount, orderId)` on it; the
 * Router and ApprovalProxy belong to same-chain swaps and calls, whose calldata cannot be read, so they are not allowed targets.
 * Same address on both chains.
 */
export const RELAY_EVM_DEPOSITORY: Partial<Record<RelayChain, string>> = {
  ethereum: "0x4cd00e387622c35bddb9b4c962c136462338bc31",
  bsc: "0x4cd00e387622c35bddb9b4c962c136462338bc31",
};

/**
 * Relay's `erc20Router` contracts, v3 and v3.2 (`/chains` reports v3.2 as `contracts.erc20Router` since the switch of 2026-10-26 and
 * both stay live, per the contract-addresses page). An order names one as the contract that fills or refunds on that chain
 * (`extraData`), so an order that names any other contract is refused. Same addresses on both chains.
 *
 * A chain missing from these two tables has no verified address: checks.ts refuses it and says so.
 */
export const RELAY_EVM_ROUTERS: Partial<Record<RelayChain, readonly string[]>> = {
  ethereum: ["0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f", "0x0729e2a4716d9f7dd17858d5d504426d228697f7"],
  bsc: ["0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f", "0x0729e2a4716d9f7dd17858d5d504426d228697f7"],
};

/**
 * Relay's Solana Depository program (`protocol.v2.depository` of chain 792703809) and its vault PDA (`depositoryVault`): the
 * program's `deposit_token` moves the tokens into the vault's associated token account. The program's `relay_depository` config
 * account (first account of the instruction, a read-only account the program owns) is not in /chains and is not pinned: Anchor
 * checks its owner and type, so it can only be a RelayDepository of this same program.
 */
export const RELAY_SOLANA = {
  depositoryProgram: "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2",
  vault: "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ",
} as const;

/**
 * Who pays a fill or a refund, as our own scan of the wallet names the sender (EVM: the transfer's `from`; Solana: the fee payer):
 * Relay's solvers (`solverAddresses` of `GET /chains`, read 2026-12-22), its routers, its depository or vault. A payment from anyone
 * else is not taken for a transfer's on Relay's word alone (engine/bridge-relay.ts). Read on-chain the same day: the
 * first EVM solver was paying out USDT and USDC on BNB Smart Chain, and the first two Solana ones USDC there, as signer and fee payer.
 */
export const RELAY_PAYERS: Record<RelayChain, readonly string[]> = {
  ethereum: [
    "0xf70da97812cb96acdf810712aa562db8dfa3dbef",
    "0x56c262027e0de4aea31d2489529cb25d23e58a8b",
    "0xabb2acd3be814a80e502575d6c1dc5f789e9cd10",
    "0xa5a5491bca93dd4c076e4906e79e7673f4a5a142",
    "0xa67d7eb4dc68fa6ce8e34ef8cadaf075b9893fbb",
    "0xada5bb90d0de0bd1b6f3938708f49295a8d1f7cb",
    "0xca7ded7e4f4ba8ab3b10009236ae6d1b95094589",
    "0x370a7e2d300c14d79d4a7ee07aaca46c4b3012cf",
    "0x331d9a049d496385998067abf6cbb6371c8d2466",
    "0x18dd3c14e34c1bc379f7538068c59160d9f68e25",
    ...RELAY_EVM_ROUTERS.ethereum!,
    RELAY_EVM_DEPOSITORY.ethereum!,
  ],
  bsc: [
    "0xf70da97812cb96acdf810712aa562db8dfa3dbef",
    "0xada5bb90d0de0bd1b6f3938708f49295a8d1f7cb",
    "0x56c262027e0de4aea31d2489529cb25d23e58a8b",
    "0xabb2acd3be814a80e502575d6c1dc5f789e9cd10",
    "0xcc4bc7882d5ec4a3716e589ab3d816b61ae47a1a",
    "0x0ec4e45f9ce3020024c0418a74cd31fbc487038f",
    "0x18dd3c14e34c1bc379f7538068c59160d9f68e25",
    "0x2bb27b73c602643f42471d4751fe4fc4eebefbd1",
    "0x331d9a049d496385998067abf6cbb6371c8d2466",
    "0xa5a5491bca93dd4c076e4906e79e7673f4a5a142",
    "0x370a7e2d300c14d79d4a7ee07aaca46c4b3012cf",
    "0xca7ded7e4f4ba8ab3b10009236ae6d1b95094589",
    "0xa67d7eb4dc68fa6ce8e34ef8cadaf075b9893fbb",
    ...RELAY_EVM_ROUTERS.bsc!,
    RELAY_EVM_DEPOSITORY.bsc!,
  ],
  solana: [
    "4KdsvcEJ2JakGhbZtMFyFZdWbt9unisT5LeCm8FmSJY3",
    "F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe",
    "DNLbQ4t95LLPevvLdcFzN8RHNN83ntQJLt26E8VTnE7p",
    RELAY_SOLANA.vault,
  ],
};

/** Solana programs a Relay transaction may name besides its own depository (the compute-budget, associated-token and token programs). */
export const SOLANA_PROGRAMS = {
  computeBudget: PROGRAMS.computeBudget,
  associatedToken: PROGRAMS.ata,
  token: PROGRAMS.token,
  system: PROGRAMS.system,
  relayDepository: RELAY_SOLANA.depositoryProgram,
} as const;

/**
 * Decimals of the stablecoins we move, pinned because a quote's own `decimals` is untrusted. Checked on-chain 2026-12-18 and
 * against `erc20Currencies` of /chains: USDC and USDT are 6 on Ethereum and Solana, and 18 on BNB Smart Chain (both of them:
 * Binance-Peg USDC is 18 too).
 */
const STABLE_DECIMALS: Record<RelayChain, number> = { ethereum: 6, bsc: 18, solana: 6 };

/** The canonical asset id (see normalizeAsset) when `asset` is one of the stablecoins we move on `chain`, else null. */
export function relayStable(chain: RelayChain, asset: string): { address: string; symbol: string; decimals: number } | null {
  const address = normalizeAsset(chain, asset);
  const hit = CHAIN_STABLES[chain].find((s) => s.address === address);
  return hit ? { address: hit.address, symbol: hit.symbol, decimals: STABLE_DECIMALS[chain] } : null;
}

/** One stablecoin move between two of our own wallets, in the origin coin's base units. The quote request and its verification both take it. */
export interface RelayMove {
  originChain: RelayChain;
  destChain: RelayChain;
  originCurrency: string;
  destCurrency: string;
  /** Exactly what leaves the source wallet, in base units of `originCurrency`. */
  amount: bigint;
  /** The source wallet: pays and signs. */
  user: string;
  /** The destination wallet of the same strategy. */
  recipient: string;
  /** Where an unfilled intent is refunded: the source wallet. */
  refundTo: string;
}
