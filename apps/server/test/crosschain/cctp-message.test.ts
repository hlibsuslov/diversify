import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { CCTP_CHAINS, cctpSupport } from "../../src/chains/cctp/config.ts";
import { maxFeeFor } from "../../src/chains/cctp/iris.ts";
import {
  CctpMessageError,
  addressToBytes32,
  decodeMessage,
  encodeBurnMessage,
  messageHash,
  mintedAmount,
  sameExceptAttested,
  verifyBurnMessage,
  type ExpectedBurn,
} from "../../src/chains/cctp/message.ts";

const SRC = CCTP_CHAINS.ethereum!;
const DST = { ...CCTP_CHAINS.ethereum!, domain: 6, tokenMessenger: "0x1111111111111111111111111111111111111111" as const };
const WALLET = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const NONCE = `0x${"ab".repeat(32)}` as Hex;

const expected: ExpectedBurn = {
  sourceDomain: SRC.domain,
  destinationDomain: DST.domain,
  sourceTokenMessenger: SRC.kind === "evm" ? SRC.tokenMessenger : "",
  destTokenMessenger: DST.tokenMessenger,
  destinationCaller: ZERO32,
  burnToken: SRC.kind === "evm" ? SRC.usdc : "",
  mintRecipient: addressToBytes32(RECIPIENT),
  amount: 25_000_000n,
  depositor: WALLET,
  maxFee: 2_500n,
  minFinalityThreshold: 2000,
};

const emitted = (over: Partial<Parameters<typeof encodeBurnMessage>[0]> = {}) =>
  encodeBurnMessage({
    sourceDomain: expected.sourceDomain,
    destinationDomain: expected.destinationDomain,
    sender: expected.sourceTokenMessenger,
    recipient: expected.destTokenMessenger,
    minFinalityThreshold: expected.minFinalityThreshold,
    burnToken: expected.burnToken,
    mintRecipient: expected.mintRecipient,
    amount: expected.amount,
    messageSender: WALLET,
    maxFee: expected.maxFee,
    ...over,
  });

const attested = (over: Partial<Parameters<typeof encodeBurnMessage>[0]> = {}) =>
  emitted({ nonce: NONCE, finalityThresholdExecuted: 2000, feeExecuted: 0n, expirationBlock: 123_456n, ...over });

describe("CCTP V2 message format", () => {
  it("round-trips every field of the header and the burn body", () => {
    const m = decodeMessage(attested({ feeExecuted: 1_000n }));
    expect(m.header).toMatchObject({
      version: 1,
      sourceDomain: 0,
      destinationDomain: 6,
      nonce: NONCE,
      minFinalityThreshold: 2000,
      finalityThresholdExecuted: 2000,
    });
    expect(m.body).toMatchObject({ version: 1, amount: 25_000_000n, maxFee: 2_500n, feeExecuted: 1_000n, expirationBlock: 123_456n, hookData: "0x" });
    expect(m.body.mintRecipient).toBe(expected.mintRecipient);
    expect(mintedAmount(m)).toBe(24_999_000n);
  });

  it("refuses a message that is not hex or too short", () => {
    expect(() => decodeMessage("not hex")).toThrow(CctpMessageError);
    expect(() => decodeMessage("0x1234")).toThrow(/bytes/);
  });

  it("hashes the message", () => {
    expect(messageHash(emitted())).toMatch(/^0x[0-9a-f]{64}$/);
    expect(messageHash(emitted())).not.toBe(messageHash(emitted({ amount: 1n })));
  });
});

describe("verifying a burn message against what was asked", () => {
  it("accepts the message as the source chain emitted it, and as Circle attested it", () => {
    expect(() => verifyBurnMessage(emitted(), expected, { attested: false })).not.toThrow();
    expect(() => verifyBurnMessage(attested(), expected, { attested: true })).not.toThrow();
  });

  it.each([
    ["amount", { amount: 24_000_000n }, /amount/],
    ["mint recipient", { mintRecipient: addressToBytes32("0x3333333333333333333333333333333333333333") }, /mintRecipient/],
    ["destination domain", { destinationDomain: 7 }, /destinationDomain/],
    ["source domain", { sourceDomain: 3 }, /sourceDomain/],
    ["recipient (the destination's token messenger)", { recipient: "0x4444444444444444444444444444444444444444" }, /recipient/],
    ["sender (the source's token messenger)", { sender: "0x4444444444444444444444444444444444444444" }, /sender/],
    ["burn token", { burnToken: "0x4444444444444444444444444444444444444444" }, /burnToken/],
    ["depositor", { messageSender: "0x4444444444444444444444444444444444444444" }, /messageSender/],
    ["fee ceiling", { maxFee: 9_999n }, /maxFee/],
    ["destination caller", { destinationCaller: addressToBytes32("0x5555555555555555555555555555555555555555") }, /destinationCaller/],
    ["finality", { minFinalityThreshold: 1000 }, /minFinalityThreshold/],
    ["hook data", { hookData: "0xdeadbeef" as Hex }, /hookData/],
  ])("refuses a message with another %s", (_name, over, why) => {
    expect(() => verifyBurnMessage(attested(over), expected, { attested: true })).toThrow(why);
    expect(() => verifyBurnMessage(emitted(over), expected, { attested: false })).toThrow(why);
  });

  it("refuses an attested message without a nonce, or whose fee is above the ceiling", () => {
    expect(() => verifyBurnMessage(emitted(), expected, { attested: true })).toThrow(/nonce/);
    expect(() => verifyBurnMessage(attested({ feeExecuted: 2_501n }), expected, { attested: true })).toThrow(/feeExecuted/);
  });

  it("refuses a message from the source chain that already carries a nonce or a fee (it would not be the burn's own)", () => {
    expect(() => verifyBurnMessage(emitted({ nonce: NONCE }), expected, { attested: false })).toThrow(/nonce/);
    expect(() => verifyBurnMessage(emitted({ feeExecuted: 5n }), expected, { attested: false })).toThrow(/feeExecuted/);
  });

  it("lets Circle fill in only the nonce, the finality executed, the fee and the expiry", () => {
    expect(sameExceptAttested(emitted(), attested({ feeExecuted: 700n }))).toBe(true);
    expect(sameExceptAttested(emitted(), attested({ amount: 24_000_000n }))).toBe(false);
    expect(sameExceptAttested(emitted(), attested({ mintRecipient: addressToBytes32("0x3333333333333333333333333333333333333333") }))).toBe(false);
    expect(sameExceptAttested(emitted(), `${attested()}00`)).toBe(false);
  });
});

describe("which chains CCTP connects here (Circle's list, read 2026-12-14)", () => {
  it("knows Ethereum and Solana, and their test networks", () => {
    expect(CCTP_CHAINS.ethereum).toMatchObject({ domain: 0, network: "mainnet", tokenMessenger: "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d" });
    expect(CCTP_CHAINS.solana).toMatchObject({ domain: 5, network: "mainnet", usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" });
    expect(CCTP_CHAINS.sepolia).toMatchObject({ domain: 0, network: "testnet", messageTransmitter: "0xe737e5cebeeba77efe34d4aa090756590b1ce275" });
    expect(CCTP_CHAINS["solana-devnet"]).toMatchObject({ domain: 5, network: "testnet" });
  });

  it("does not treat BNB Smart Chain as a USDC CCTP chain", () => {
    expect(CCTP_CHAINS.bsc).toBeUndefined();
    const s = cctpSupport("ethereum", "bsc");
    expect(s).toMatchObject({ supported: false, executable: false });
    expect(s.reason).toMatch(/BNB Smart Chain is not a USDC CCTP chain/);
  });

  it("plans Ethereum and Solana but does not execute the Solana leg", () => {
    expect(cctpSupport("ethereum", "solana")).toMatchObject({ supported: true, executable: false });
    expect(cctpSupport("solana", "ethereum").reason).toMatch(/Not executable yet/);
  });

  it("keeps test networks and the main networks apart, and refuses a chain to itself", () => {
    expect(cctpSupport("ethereum", "sepolia").supported).toBe(false);
    expect(cctpSupport("sepolia", "solana-devnet").supported).toBe(true);
    expect(cctpSupport("ethereum", "ethereum").supported).toBe(false);
    expect(cctpSupport("mock", "ethereum").supported).toBe(false);
  });
});

describe("the fee ceiling put in a burn", () => {
  it("is zero for a standard transfer and a rounded-up share for a fast one", () => {
    expect(maxFeeFor(1_000_000_000n, 0)).toBe(0n);
    // 1 bp plus a 1 bp margin of 1,000 USDC = 0.2 USDC
    expect(maxFeeFor(1_000_000_000n, 1)).toBe(200_000n);
    expect(maxFeeFor(1_000_001n, 1)).toBe(201n);
  });
});
