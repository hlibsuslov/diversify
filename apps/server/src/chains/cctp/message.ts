import { concatHex, hexToBigInt, hexToBytes, isHex, keccak256, pad, size, slice, toHex } from "viem";
import type { Address, Hex } from "viem";

/**
 * CCTP V2 messages, decoded from their bytes (Circle, "CCTP technical guide"; circlefin/evm-cctp-contracts MessageV2 and
 * BurnMessageV2). A message is verified byte by byte against what this engine asked for before an attestation is submitted:
 * Circle's API is an outside party, and a message it returns is only ever used when it says exactly what the owner approved.
 */

export const HEADER_BYTES = 148;
const BURN_BODY_BYTES = 228;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;

export interface CctpHeader {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  nonce: Hex;
  sender: Hex;
  recipient: Hex;
  destinationCaller: Hex;
  minFinalityThreshold: number;
  finalityThresholdExecuted: number;
}

export interface CctpBurnBody {
  version: number;
  burnToken: Hex;
  mintRecipient: Hex;
  amount: bigint;
  messageSender: Hex;
  maxFee: bigint;
  feeExecuted: bigint;
  expirationBlock: bigint;
  hookData: Hex;
}

export interface CctpMessage {
  header: CctpHeader;
  body: CctpBurnBody;
}

export class CctpMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CctpMessageError";
  }
}

const u32 = (hex: Hex, offset: number): number => Number(hexToBigInt(slice(hex, offset, offset + 4)));
const word = (hex: Hex, offset: number): Hex => slice(hex, offset, offset + 32);

/** An address as the 32-byte word CCTP carries (EVM: left-padded). */
export const addressToBytes32 = (address: string): Hex => pad(address.toLowerCase() as Hex, { size: 32 });

export function bytes32ToAddress(value: Hex): Address {
  return `0x${value.slice(-40)}`.toLowerCase() as Address;
}

export function decodeMessage(message: string): CctpMessage {
  if (!isHex(message)) throw new CctpMessageError("The message is not hex");
  const length = size(message);
  if (length < HEADER_BYTES + BURN_BODY_BYTES)
    throw new CctpMessageError(`The message is ${length} bytes; a burn message has at least ${HEADER_BYTES + BURN_BODY_BYTES}`);
  const body = slice(message, HEADER_BYTES);
  return {
    header: {
      version: u32(message, 0),
      sourceDomain: u32(message, 4),
      destinationDomain: u32(message, 8),
      nonce: word(message, 12),
      sender: word(message, 44),
      recipient: word(message, 76),
      destinationCaller: word(message, 108),
      minFinalityThreshold: u32(message, 140),
      finalityThresholdExecuted: u32(message, 144),
    },
    body: {
      version: u32(body, 0),
      burnToken: word(body, 4),
      mintRecipient: word(body, 36),
      amount: hexToBigInt(word(body, 68)),
      messageSender: word(body, 100),
      maxFee: hexToBigInt(word(body, 132)),
      feeExecuted: hexToBigInt(word(body, 164)),
      expirationBlock: hexToBigInt(word(body, 196)),
      hookData: size(body) > BURN_BODY_BYTES ? slice(body, BURN_BODY_BYTES) : "0x",
    },
  };
}

/** What the engine asked for, to hold a message against. Addresses are those of the source chain's and destination's contracts. */
export interface ExpectedBurn {
  sourceDomain: number;
  destinationDomain: number;
  /** TokenMessengerV2 on the source chain: the message's sender. */
  sourceTokenMessenger: string;
  /** TokenMessengerV2 on the destination chain: the message's recipient. */
  destTokenMessenger: string;
  /** Bytes32 of the account allowed to call receiveMessage, zero for anyone. */
  destinationCaller: Hex;
  burnToken: string;
  /** Bytes32 of the account that is minted the USDC. */
  mintRecipient: Hex;
  amount: bigint;
  /** The account that called depositForBurn. */
  depositor: string;
  maxFee: bigint;
  minFinalityThreshold: number;
}

export interface VerifyOptions {
  /** The message came from the attestation service, with the fields only it fills in (nonce, finality, fee, expiry). */
  attested: boolean;
}

/** Throws a CctpMessageError naming the first field that is not what the engine asked for. */
export function verifyBurnMessage(message: string, expected: ExpectedBurn, opts: VerifyOptions): CctpMessage {
  const m = decodeMessage(message);
  const bad = (field: string, got: unknown, want: unknown): never => {
    throw new CctpMessageError(`CCTP message ${field} is ${String(got)}; expected ${String(want)}`);
  };
  const { header: h, body: b } = m;
  if (h.version !== 1) bad("version", h.version, 1);
  if (h.sourceDomain !== expected.sourceDomain) bad("sourceDomain", h.sourceDomain, expected.sourceDomain);
  if (h.destinationDomain !== expected.destinationDomain) bad("destinationDomain", h.destinationDomain, expected.destinationDomain);
  if (h.sender !== addressToBytes32(expected.sourceTokenMessenger)) bad("sender", bytes32ToAddress(h.sender), expected.sourceTokenMessenger);
  if (h.recipient !== addressToBytes32(expected.destTokenMessenger)) bad("recipient", bytes32ToAddress(h.recipient), expected.destTokenMessenger);
  if (h.destinationCaller !== expected.destinationCaller) bad("destinationCaller", h.destinationCaller, expected.destinationCaller);
  if (h.minFinalityThreshold !== expected.minFinalityThreshold) bad("minFinalityThreshold", h.minFinalityThreshold, expected.minFinalityThreshold);
  if (b.version !== 1) bad("body version", b.version, 1);
  if (b.burnToken !== addressToBytes32(expected.burnToken)) bad("burnToken", bytes32ToAddress(b.burnToken), expected.burnToken);
  if (b.mintRecipient !== expected.mintRecipient) bad("mintRecipient", b.mintRecipient, expected.mintRecipient);
  if (b.amount !== expected.amount) bad("amount", b.amount, expected.amount);
  if (b.messageSender !== addressToBytes32(expected.depositor)) bad("messageSender", bytes32ToAddress(b.messageSender), expected.depositor);
  if (b.maxFee !== expected.maxFee) bad("maxFee", b.maxFee, expected.maxFee);
  // A burn here carries no hook: nothing on the destination runs but the mint.
  if (b.hookData !== "0x") bad("hookData", b.hookData, "empty");
  if (opts.attested) {
    if (h.nonce === ZERO32) bad("nonce", "zero", "assigned by the attestation service");
    if (b.feeExecuted > b.maxFee) bad("feeExecuted", b.feeExecuted, `at most ${b.maxFee}`);
    if (b.feeExecuted >= b.amount) bad("feeExecuted", b.feeExecuted, `below ${b.amount}`);
  } else {
    // As the source chain emitted it: the fields Circle fills in afterwards are still empty.
    if (h.nonce !== ZERO32) bad("nonce", h.nonce, "empty before attestation");
    if (b.feeExecuted !== 0n) bad("feeExecuted", b.feeExecuted, 0);
  }
  return m;
}

/**
 * The attested message is the emitted one with only nonce, finalityThresholdExecuted, feeExecuted and expirationBlock filled in:
 * everything else must be byte-identical, so the attestation service cannot swap a field the owner approved.
 */
export function sameExceptAttested(emitted: string, attested: string): boolean {
  const a = hexToBytes(emitted as Hex);
  const b = hexToBytes(attested as Hex);
  if (a.length !== b.length) return false;
  const filled = (i: number): boolean => (i >= 12 && i < 44) || (i >= 144 && i < 148) || (i >= HEADER_BYTES + 164 && i < HEADER_BYTES + 228);
  for (let i = 0; i < a.length; i++) if (!filled(i) && a[i] !== b[i]) return false;
  return true;
}

/** Hash that names a message across both chains (the key of the attestation, as the contracts hash it). */
export const messageHash = (message: string): Hex => keccak256(message as Hex);

/** What the recipient is minted: the amount less the fee taken at mint. */
export const mintedAmount = (m: CctpMessage): bigint => m.body.amount - m.body.feeExecuted;

/** Builds a message as the contracts do (tests, and the engine's own expectation of what a burn emits). */
export function encodeBurnMessage(f: {
  sourceDomain: number;
  destinationDomain: number;
  nonce?: Hex;
  sender: string;
  recipient: string;
  destinationCaller?: Hex;
  minFinalityThreshold: number;
  finalityThresholdExecuted?: number;
  burnToken: string;
  mintRecipient: Hex;
  amount: bigint;
  messageSender: string;
  maxFee: bigint;
  feeExecuted?: bigint;
  expirationBlock?: bigint;
  hookData?: Hex;
}): Hex {
  const n32 = (v: bigint): Hex => pad(toHex(v), { size: 32 });
  const n4 = (v: number): Hex => pad(toHex(v), { size: 4 });
  return concatHex([
    n4(1),
    n4(f.sourceDomain),
    n4(f.destinationDomain),
    f.nonce ?? ZERO32,
    addressToBytes32(f.sender),
    addressToBytes32(f.recipient),
    f.destinationCaller ?? ZERO32,
    n4(f.minFinalityThreshold),
    n4(f.finalityThresholdExecuted ?? 0),
    n4(1),
    addressToBytes32(f.burnToken),
    f.mintRecipient,
    n32(f.amount),
    addressToBytes32(f.messageSender),
    n32(f.maxFee),
    n32(f.feeExecuted ?? 0n),
    n32(f.expirationBlock ?? 0n),
    f.hookData ?? "0x",
  ]);
}
