import type { BridgePlan, ChainKey } from "@diversify/shared";
import type { Hex } from "viem";
import type { CctpChain } from "../../src/chains/cctp/config.ts";
import { addressToBytes32, encodeBurnMessage } from "../../src/chains/cctp/message.ts";
import type { BridgeOpRow } from "../../src/db/bridge-store.ts";

/** Two EVM chains that CCTP connects, for tests: the engine's own chain keys with a synthetic domain table (this app's real EVM set has only one CCTP chain). */
export const SRC_KEY: ChainKey = "ethereum";
export const DST_KEY: ChainKey = "sepolia";
export const SRC: Extract<CctpChain, { kind: "evm" }> = {
  kind: "evm",
  domain: 0,
  network: "mainnet",
  tokenMessenger: "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d",
  messageTransmitter: "0x81d40f21f12a8f0e3252bccb954d722d4c464b64",
  usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
};
export const DST: Extract<CctpChain, { kind: "evm" }> = {
  kind: "evm",
  domain: 6,
  network: "mainnet",
  tokenMessenger: "0x1111111111111111111111111111111111111111",
  messageTransmitter: "0x2222222222222222222222222222222222222222",
  usdc: "0x3333333333333333333333333333333333333333",
};
export const TABLE: Partial<Record<ChainKey, CctpChain>> = { [SRC_KEY]: SRC, [DST_KEY]: DST };

export const SRC_WALLET = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
export const DST_WALLET = "0x9999999999999999999999999999999999999999";
export const AMOUNT = 25_000_000n;
export const NONCE = `0x${"ab".repeat(32)}` as Hex;
export const BURN_HASH = `0x${"c1".repeat(32)}`;

export function planFixture(over: Partial<BridgePlan> = {}): BridgePlan {
  return {
    adapter: "cctp-v2",
    speed: "standard",
    minFinalityThreshold: 2000,
    maxFee: "0",
    minReceive: AMOUNT.toString(),
    buy: null,
    maxWaitSec: 6 * 3600,
    ...over,
  };
}

export function opFixture(over: Partial<BridgeOpRow> = {}): BridgeOpRow {
  return {
    id: "op-1",
    state: "APPROVED",
    adapter: "cctp-v2",
    kind: "manual",
    strategyId: null,
    provider: null,
    policyHash: null,
    usdValue: null,
    mode: "live",
    sourceChain: SRC_KEY,
    destChain: DST_KEY,
    sourceWalletId: "w-src",
    destWalletId: "w-dst",
    recipient: DST_WALLET,
    sourceAsset: SRC.usdc,
    destAsset: DST.usdc,
    amount: AMOUNT.toString(),
    plan: planFixture(),
    planHash: "h".repeat(64),
    receivedAmount: null,
    sourceTxs: [],
    destTxs: [],
    sourceTxHash: null,
    message: null,
    attestedMessage: null,
    attestation: null,
    messageHash: null,
    nonce: null,
    destTxHash: null,
    buyExecutionId: null,
    deadlineAt: null,
    note: null,
    error: null,
    resumeState: null,
    attempts: 0,
    nextCheckAt: 0,
    createdBy: "owner",
    approvedBy: "owner",
    approvedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  };
}

/** The message the burn of `opFixture` emits, and as Circle attests it. */
export function burnMessage(over: Partial<Parameters<typeof encodeBurnMessage>[0]> = {}, attested = false): Hex {
  return encodeBurnMessage({
    sourceDomain: SRC.domain,
    destinationDomain: DST.domain,
    sender: SRC.tokenMessenger,
    recipient: DST.tokenMessenger,
    minFinalityThreshold: 2000,
    burnToken: SRC.usdc,
    mintRecipient: addressToBytes32(DST_WALLET),
    amount: AMOUNT,
    messageSender: SRC_WALLET,
    maxFee: 0n,
    ...(attested ? { nonce: NONCE, finalityThresholdExecuted: 2000, feeExecuted: 0n, expirationBlock: 99_999n } : {}),
    ...over,
  });
}
