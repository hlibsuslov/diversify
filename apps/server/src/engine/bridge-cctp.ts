import type { BridgeSpeed, ChainKey } from "@diversify/shared";
import { keccak256, type Hex } from "viem";
import {
  CCTP_CHAINS,
  ATTESTATION_SEC,
  FINALITY,
  MAX_BURN_USDC,
  cctpSupport,
  type CctpChain,
  type CctpEvmChain,
  type CctpSupport,
} from "../chains/cctp/config.ts";
import { approveBurnTx, depositForBurnTx, receiveMessageTx } from "../chains/cctp/evm-txs.ts";
import { IrisClient, maxFeeFor } from "../chains/cctp/iris.ts";
import {
  CctpMessageError,
  addressToBytes32,
  decodeMessage,
  mintedAmount,
  sameExceptAttested,
  verifyBurnMessage,
  type ExpectedBurn,
} from "../chains/cctp/message.ts";
import type { ChainDriver, PreparedTx } from "../chains/types.ts";
import type { BridgeOpRow } from "../db/bridge-store.ts";

/**
 * The bridge adapter: how USDC moves between two chains. One adapter exists, Circle's CCTP V2 (burn on the source, attested by
 * Circle, mint on the destination), for EVM legs. A Solana leg is described (domain, programs) and priced, never signed:
 * `support()` says so, and an operation for it is refused.
 *
 * Nothing here signs or sends: it builds the transactions, reads what the chains and Circle say, and refuses a message that is
 * not exactly the burn the owner approved. The stepper (bridge.ts) does the signing, persistence and waiting.
 */

export interface BridgeQuote {
  feeBps: number;
  /** The ceiling put in the burn, USDC base units. */
  maxFee: bigint;
  minFinalityThreshold: number;
  timeSec: { min: number; max: number };
}

export interface BridgeWallets {
  /** The wallet that burns. */
  source: string;
  /** The wallet that relays the mint (any address could; this one pays the destination gas). */
  dest: string;
}

export type BurnOutcome =
  { state: "pending" } | { state: "failed" } | { state: "mismatch"; error: string } | { state: "confirmed"; message: string; messageHash: string };

export type AttestationOutcome =
  { state: "pending" } | { state: "mismatch"; error: string } | { state: "complete"; message: string; attestation: string; nonce: string };

/**
 * Where a transfer that is filled by someone else (a solver) stands. Money is believed only when the destination wallet shows it:
 * `arrived` carries what the wallet measurably received and the transaction that paid it; `refunded` is the same for the source wallet.
 */
export type ArrivalOutcome =
  | { state: "pending" }
  | { state: "arrived"; amount: bigint; txHash: string }
  | { state: "refunded"; amount: bigint; txHash: string }
  | { state: "mismatch"; error: string };

export interface BridgeAdapter {
  readonly id: string;
  /** The label of the source transaction that moves the money (the burn of CCTP, the deposit of Relay): its confirmation ends the point of no return. */
  readonly moneyTxLabel: "burn" | "deposit";
  /**
   * Adapters whose transfers are filled by a third party (no attestation, no mint of ours) say how it ended. Present: the stepper
   * leaves BRIDGE_PENDING by this instead of by attestation and receive transaction.
   */
  arrival?(op: BridgeOpRow, w: BridgeWallets): Promise<ArrivalOutcome>;
  /** USDC on this chain, or null when the adapter can't bridge from or to it. */
  assetOn(chain: ChainKey): string | null;
  support(from: ChainKey, to: ChainKey): CctpSupport;
  quote(req: { from: ChainKey; to: ChainKey; amount: bigint; speed: BridgeSpeed }): Promise<BridgeQuote>;
  /** The next transaction of the source leg to sign (an exact-amount approval when the allowance is short, then the burn); null when there is none to sign now. */
  nextSourceTx(op: BridgeOpRow, w: BridgeWallets): Promise<PreparedTx | null>;
  readBurn(op: BridgeOpRow, w: BridgeWallets): Promise<BurnOutcome>;
  attestation(op: BridgeOpRow, w: BridgeWallets): Promise<AttestationOutcome>;
  isReceived(op: BridgeOpRow): Promise<boolean>;
  receiveTx(op: BridgeOpRow): PreparedTx;
  /** What the destination mints for this message: the amount less the fee Circle took at mint. */
  mintedFrom(attestedMessage: string): bigint;
}

export class BridgeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeRefusal";
  }
}

/**
 * The node asked doesn't show yet what a transaction of ours that has a receipt did (the allowance of a mined approval). Not a failure:
 * the next transaction waits a moment and the node is asked again.
 */
export class NodeBehind extends Error {}

/** The next source transaction must not be signed (a quote that no longer verifies): nothing was sent, so it ends the operation before the money moves. */
export class SourceRefusal extends BridgeRefusal {
  constructor(message: string) {
    super(message);
    this.name = "SourceRefusal";
  }
}

export interface CctpAdapterDeps {
  chains: { get(chain: ChainKey): ChainDriver };
  /** The CCTP chains (default: Circle's published ones). Tests pass their own. */
  table?: Partial<Record<ChainKey, CctpChain>>;
  iris?: (network: "mainnet" | "testnet") => IrisClient;
}

const ZERO32 = `0x${"00".repeat(32)}` as Hex;

export class CctpAdapter implements BridgeAdapter {
  readonly id = "cctp-v2";
  readonly moneyTxLabel = "burn";
  private chains: CctpAdapterDeps["chains"];
  private table: Partial<Record<ChainKey, CctpChain>>;
  private iris: NonNullable<CctpAdapterDeps["iris"]>;
  private irisCache = new Map<string, IrisClient>();

  constructor(deps: CctpAdapterDeps) {
    this.chains = deps.chains;
    this.table = deps.table ?? CCTP_CHAINS;
    const make = deps.iris ?? ((network) => new IrisClient(network));
    this.iris = (network) => {
      let client = this.irisCache.get(network);
      if (!client) {
        client = make(network);
        this.irisCache.set(network, client);
      }
      return client;
    };
  }

  assetOn(chain: ChainKey): string | null {
    return this.table[chain]?.usdc ?? null;
  }

  support(from: ChainKey, to: ChainKey): CctpSupport {
    if (this.table === CCTP_CHAINS) return cctpSupport(from, to);
    const a = this.table[from];
    const b = this.table[to];
    if (from === to) return { supported: false, executable: false, reason: "Source and destination are the same chain" };
    if (!a || !b) return { supported: false, executable: false, reason: `${!a ? from : to} has no CCTP domain here` };
    if (a.network !== b.network) return { supported: false, executable: false, reason: "A testnet and a mainnet are not connected" };
    if (a.kind !== "evm" || b.kind !== "evm")
      return { supported: true, executable: false, reason: "Not executable yet: a Solana leg of CCTP is plan-only here" };
    return { supported: true, executable: true, reason: null };
  }

  private evm(chain: ChainKey): CctpEvmChain {
    const c = this.table[chain];
    if (!c || c.kind !== "evm") throw new BridgeRefusal(`${chain} is not an EVM CCTP chain this engine can sign for`);
    return c;
  }

  async quote(req: { from: ChainKey; to: ChainKey; amount: bigint; speed: BridgeSpeed }): Promise<BridgeQuote> {
    const a = this.table[req.from];
    const b = this.table[req.to];
    const s = this.support(req.from, req.to);
    if (!a || !b || !s.supported) throw new BridgeRefusal(s.reason ?? "No CCTP route");
    if (req.amount <= 0n || req.amount > MAX_BURN_USDC) throw new BridgeRefusal("Circle accepts burns above 0 and up to 10,000,000 USDC");
    const threshold = req.speed === "fast" ? FINALITY.fast : FINALITY.standard;
    const feeBps = await this.iris(a.network).feeBps(a.domain, b.domain, threshold);
    if (feeBps === null) throw new BridgeRefusal(`Circle lists no ${req.speed} transfer fee for this route`);
    const group = a.kind === "solana" ? "solana" : "ethereum";
    return { feeBps, maxFee: maxFeeFor(req.amount, feeBps), minFinalityThreshold: threshold, timeSec: ATTESTATION_SEC[group][req.speed] };
  }

  /** What a burn must say, from the operation alone: nothing is taken from Circle's answer. */
  expected(op: BridgeOpRow, depositor: string): ExpectedBurn {
    const src = this.evm(op.sourceChain);
    const dst = this.evm(op.destChain);
    return {
      sourceDomain: src.domain,
      destinationDomain: dst.domain,
      sourceTokenMessenger: src.tokenMessenger,
      destTokenMessenger: dst.tokenMessenger,
      destinationCaller: ZERO32,
      burnToken: src.usdc,
      mintRecipient: addressToBytes32(op.recipient),
      amount: BigInt(op.amount),
      depositor,
      maxFee: BigInt(op.plan.maxFee),
      minFinalityThreshold: op.plan.minFinalityThreshold,
    };
  }

  async nextSourceTx(op: BridgeOpRow, w: BridgeWallets): Promise<PreparedTx | null> {
    const src = this.evm(op.sourceChain);
    const dst = this.evm(op.destChain);
    const reader = this.chains.get(op.sourceChain).cctp;
    if (!reader) throw new BridgeRefusal(`${op.sourceChain} can't read CCTP state`);
    const amount = BigInt(op.amount);
    const live = (label: string) => op.sourceTxs.some((t) => t.label === label && t.state !== "expired" && t.state !== "failed");
    if (live("burn")) return null;
    const approveRecord = op.sourceTxs.find((t) => t.label === "approve" && t.state !== "expired" && t.state !== "failed");
    if (approveRecord && approveRecord.state !== "confirmed") return null;
    const allowance = await reader.allowance(src.usdc, w.source, src.tokenMessenger);
    if (allowance < amount) {
      // An approval that confirmed but isn't visible to this node yet: wait, rather than sign a burn that would fail.
      if (approveRecord) throw new BridgeRefusal("The approval is mined but the node does not show the allowance yet");
      return approveBurnTx(src.usdc, src.tokenMessenger, amount);
    }
    return depositForBurnTx(
      {
        tokenMessenger: src.tokenMessenger,
        usdc: src.usdc,
        amount,
        destinationDomain: dst.domain,
        mintRecipient: op.recipient,
        maxFee: BigInt(op.plan.maxFee),
        minFinalityThreshold: op.plan.minFinalityThreshold,
      },
      approveRecord !== undefined,
    );
  }

  async readBurn(op: BridgeOpRow, w: BridgeWallets): Promise<BurnOutcome> {
    const src = this.evm(op.sourceChain);
    const reader = this.chains.get(op.sourceChain).cctp;
    if (!reader) throw new BridgeRefusal(`${op.sourceChain} can't read CCTP state`);
    if (!op.sourceTxHash) throw new BridgeRefusal("The operation has no burn transaction");
    const receipt = await reader.burnReceipt(op.sourceTxHash, src.messageTransmitter);
    if (receipt.state !== "confirmed") return receipt;
    if (receipt.messages.length !== 1) return { state: "mismatch", error: `The burn emitted ${receipt.messages.length} CCTP messages; expected exactly one` };
    const message = receipt.messages[0]!;
    try {
      // The depositor is the wallet that signed the burn: its address is the one the message must name.
      verifyBurnMessage(message, this.expected(op, w.source), { attested: false });
    } catch (err) {
      if (err instanceof CctpMessageError) return { state: "mismatch", error: err.message };
      throw err;
    }
    return { state: "confirmed", message, messageHash: keccak256(message as Hex) };
  }

  async attestation(op: BridgeOpRow, w: BridgeWallets): Promise<AttestationOutcome> {
    const src = this.evm(op.sourceChain);
    if (!op.sourceTxHash || !op.message) throw new BridgeRefusal("The burn has not been read yet");
    const got = await this.iris(src.network).attestation(src.domain, op.sourceTxHash);
    if (got.state === "pending" || !got.message || !got.attestation) return { state: "pending" };
    try {
      verifyBurnMessage(got.message, this.expected(op, w.source), { attested: true });
      if (!sameExceptAttested(op.message, got.message)) throw new CctpMessageError("The attested message differs from the one the burn emitted");
    } catch (err) {
      if (err instanceof CctpMessageError) return { state: "mismatch", error: err.message };
      throw err;
    }
    return { state: "complete", message: got.message, attestation: got.attestation, nonce: decodeMessage(got.message).header.nonce };
  }

  async isReceived(op: BridgeOpRow): Promise<boolean> {
    const dst = this.evm(op.destChain);
    const reader = this.chains.get(op.destChain).cctp;
    if (!reader) throw new BridgeRefusal(`${op.destChain} can't read CCTP state`);
    if (!op.nonce) throw new BridgeRefusal("The operation has no message nonce yet");
    return reader.usedNonce(dst.messageTransmitter, op.nonce);
  }

  receiveTx(op: BridgeOpRow): PreparedTx {
    const dst = this.evm(op.destChain);
    if (!op.attestedMessage || !op.attestation) throw new BridgeRefusal("The operation has no attestation yet");
    return receiveMessageTx(dst.messageTransmitter, op.attestedMessage, op.attestation);
  }

  mintedFrom(attestedMessage: string): bigint {
    return mintedAmount(decodeMessage(attestedMessage));
  }
}
