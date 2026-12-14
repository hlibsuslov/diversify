import type { ChainKey } from "@diversify/shared";
import type { Address } from "viem";

/**
 * Circle CCTP V2 (USDC burn and mint), as published by Circle. Every value below was read from Circle's documentation on
 * 2026-12-14 (links in docs/CROSS_CHAIN.md), never guessed:
 *   domains:      developers.circle.com/cctp/concepts/supported-chains-and-domains
 *   EVM contracts: developers.circle.com/cctp/references/contract-addresses
 *   Solana programs: developers.circle.com/cctp/references/solana-programs
 *   USDC tokens:  developers.circle.com/stablecoins/usdc-contract-addresses
 * BNB Smart Chain (domain 17) carries CCTP for USYC only: "USDC: supported on all CCTP domains except BNB Smart Chain". The
 * attestation API answers 400 for a USDC fee query to domain 17 (checked live). So BSC is not a bridge endpoint here.
 */

export type CctpNetwork = "mainnet" | "testnet";

export interface CctpEvmChain {
  kind: "evm";
  domain: number;
  network: CctpNetwork;
  /** TokenMessengerV2: the contract that burns (depositForBurn) and mints. */
  tokenMessenger: Address;
  /** MessageTransmitterV2: emits MessageSent, and receives attested messages (receiveMessage). */
  messageTransmitter: Address;
  /** Native USDC (the burn token). */
  usdc: Address;
}

export interface CctpSolanaChain {
  kind: "solana";
  domain: number;
  network: CctpNetwork;
  messageTransmitter: string;
  tokenMessengerMinter: string;
  usdc: string;
}

export type CctpChain = CctpEvmChain | CctpSolanaChain;

export const CCTP_CHAINS: Partial<Record<ChainKey, CctpChain>> = {
  ethereum: {
    kind: "evm",
    domain: 0,
    network: "mainnet",
    tokenMessenger: "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d",
    messageTransmitter: "0x81d40f21f12a8f0e3252bccb954d722d4c464b64",
    usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  },
  sepolia: {
    kind: "evm",
    domain: 0,
    network: "testnet",
    tokenMessenger: "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa",
    messageTransmitter: "0xe737e5cebeeba77efe34d4aa090756590b1ce275",
    usdc: "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238",
  },
  solana: {
    kind: "solana",
    domain: 5,
    network: "mainnet",
    messageTransmitter: "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC",
    tokenMessengerMinter: "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
    usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  },
  "solana-devnet": {
    kind: "solana",
    domain: 5,
    network: "testnet",
    messageTransmitter: "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC",
    tokenMessengerMinter: "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
    usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  },
};

/** Circle's attestation service (Iris). Rate limit 40 requests a second; beyond it every call is blocked for five minutes. */
export const IRIS_HOSTS: Record<CctpNetwork, string> = {
  mainnet: "https://iris-api.circle.com",
  testnet: "https://iris-api-sandbox.circle.com",
};

/** minFinalityThreshold values CCTP V2 defines: 1000 confirmed (fast), 2000 finalized (standard). */
export const FINALITY = { fast: 1000, standard: 2000 } as const;

/** Circle caps one burn at 10 million USDC. */
export const MAX_BURN_USDC = 10_000_000n * 1_000_000n;

/**
 * Average time from the burn to an attestation (Circle, "Finality and block confirmations"): Ethereum ~15-19 minutes standard and
 * ~20 seconds fast; Solana ~17 seconds standard and under a second fast. A wide upper bound covers a slow day.
 */
export const ATTESTATION_SEC: Record<"ethereum" | "solana", Record<"standard" | "fast", { min: number; max: number }>> = {
  ethereum: { standard: { min: 15 * 60, max: 25 * 60 }, fast: { min: 20, max: 120 } },
  solana: { standard: { min: 17, max: 120 }, fast: { min: 1, max: 60 } },
};

export interface CctpSupport {
  supported: boolean;
  /** This engine can sign both legs today. */
  executable: boolean;
  reason: string | null;
}

/** Whether USDC can go from one chain to the other through CCTP, and whether this engine can carry out both legs. */
export function cctpSupport(from: ChainKey, to: ChainKey): CctpSupport {
  const a = CCTP_CHAINS[from];
  const b = CCTP_CHAINS[to];
  if (from === to) return { supported: false, executable: false, reason: "Source and destination are the same chain" };
  if (!a || !b) {
    const missing = !a ? from : to;
    return {
      supported: false,
      executable: false,
      reason:
        missing === "bsc" || missing === "bsc-testnet"
          ? "BNB Smart Chain is not a USDC CCTP chain (Circle supports USDC on every CCTP domain except BNB Smart Chain)"
          : `${missing} has no CCTP domain here`,
    };
  }
  if (a.network !== b.network) return { supported: false, executable: false, reason: "A testnet and a mainnet are not connected" };
  if (a.kind === "solana" || b.kind === "solana") {
    const side = a.kind === "solana" ? "source" : "destination";
    return {
      supported: true,
      executable: false,
      reason: `Not executable yet: the Solana ${side} leg of CCTP is plan-only here (the program's accounts are not built or verified); plan it, and bridge by hand`,
    };
  }
  return { supported: true, executable: true, reason: null };
}
