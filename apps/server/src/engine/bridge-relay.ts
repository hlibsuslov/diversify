import { CHAINS, normalizeAsset, type BridgeSpeed, type ChainKey } from "@diversify/shared";
import { verifyRelayQuote, type RelayVerdict } from "../chains/relay/checks.ts";
import type { RelayClient } from "../chains/relay/client.ts";
import { RELAY_CHAINS, relayStable, type RelayChain, type RelayMove } from "../chains/relay/contracts.ts";
import type { CctpSupport } from "../chains/cctp/config.ts";
import type { ChainDriver, PreparedTx } from "../chains/types.ts";
import { laneBatchId, type BridgeOpRow } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";
import { originGas, signingRoom, type OriginGas, type OriginGasDeps } from "./lane-gas.ts";
import { HELD_NOTE } from "./lane-holds.ts";
import {
  BridgeRefusal,
  SourceRefusal,
  type ArrivalOutcome,
  type AttestationOutcome,
  type BridgeAdapter,
  type BridgeQuote,
  type BridgeWallets,
  type BurnOutcome,
} from "./bridge-cctp.ts";

/**
 * Relay as a bridge adapter, for lane transfers (docs/CHAIN_LANES.md, phase 4). The funder asks for a quote and verifies it; this
 * adapter is what the bridge stepper calls to carry the transfer out, and it believes nothing the funder stored:
 *
 *  - Before every signature the stored quote is verified again (`verifyRelayQuote`, AGENTS.md money rule 4) against what the
 *    operation says and the wallets say: the coins and chains, the exact amount, the source wallet as sender and as refund address,
 *    the destination wallet, one of the strategy's own lanes, as recipient, the pinned depository and programs, an exact approval, the
 *    output floor and the cost within the owner's limit. The amount is also held against the credits the transfer consumed.
 *  - A quote that no longer passes, or is too old, is refused before anything is signed: the operation ends FAILED and its credits
 *    go back to the pot. A transaction already signed is never rebuilt: the stepper re-sends the stored one.
 *  - How it ended is read from Relay's status, and believed only when the monitor shows the money on the wallet that should have it
 *    (the fill on the destination, the refund on the source), measured from the deposit it recorded.
 *
 * The signatures themselves are the stepper's: this class builds the transactions and reads, it never signs or sends.
 */

/** A quote older than this is not signed (the deposit may land after the order's own deadline); the funder quotes right before it starts. */
export const LANE_QUOTE_MAX_AGE_MS = 10 * 60_000;

/** How far above its quote a fill may be (a solver paying a little more than quoted): anything beyond is not this transfer. */
const ARRIVAL_SLACK_PCT = 1;

/**
 * The most a transfer can pay out: a fill, or a refund that lands on the destination chain, up to its quote and a little over; a
 * refund on the source chain up to what was sent. Applies to what Relay's status leads to and to what the owner states alike.
 */
export function payoutCeiling(op: Pick<BridgeOpRow, "amount" | "plan">, kind: "fill" | "refund"): bigint {
  if (kind === "refund") return BigInt(op.amount);
  return (BigInt(op.plan.lane?.quote.outAmount ?? "0") * BigInt(100 + ARRIVAL_SLACK_PCT)) / 100n;
}

/** What a transfer asks of Relay and what its quote is verified against: the operation's own fields, never the quote's. */
export function relayMoveOf(i: {
  sourceChain: ChainKey;
  destChain: ChainKey;
  sourceAsset: string;
  destAsset: string;
  amount: bigint;
  sourceAddress: string;
  destAddress: string;
}): RelayMove {
  return {
    originChain: i.sourceChain as RelayChain,
    destChain: i.destChain as RelayChain,
    originCurrency: i.sourceAsset,
    destCurrency: i.destAsset,
    amount: i.amount,
    user: i.sourceAddress,
    recipient: i.destAddress,
    refundTo: i.sourceAddress,
  };
}

export const isRelayChain = (chain: ChainKey): chain is RelayChain => (RELAY_CHAINS as readonly string[]).includes(chain);

export interface RelayAdapterDeps {
  store: Store;
  chains: { get(chain: ChainKey): ChainDriver };
  client: Pick<RelayClient, "status">;
  prices: OriginGasDeps["prices"];
  now?: () => number;
}

export class RelayBridgeAdapter implements BridgeAdapter {
  readonly id = "relay";
  readonly moneyTxLabel = "deposit";
  private store: Store;
  private chains: RelayAdapterDeps["chains"];
  private client: RelayAdapterDeps["client"];
  private prices: RelayAdapterDeps["prices"];
  private clock: () => number;

  constructor(deps: RelayAdapterDeps) {
    this.prices = deps.prices;
    this.store = deps.store;
    this.chains = deps.chains;
    this.client = deps.client;
    this.clock = deps.now ?? Date.now;
  }

  assetOn(): string | null {
    return null; // lane transfers name their coins themselves; the owner's bridge tool is CCTP's
  }

  support(from: ChainKey, to: ChainKey): CctpSupport {
    if (from === to) return { supported: false, executable: false, reason: "Source and destination are the same chain" };
    if (!isRelayChain(from) || !isRelayChain(to))
      return { supported: false, executable: false, reason: "Relay moves only between Ethereum, BNB Smart Chain and Solana" };
    return { supported: true, executable: true, reason: null };
  }

  async quote(_req: { from: ChainKey; to: ChainKey; amount: bigint; speed: BridgeSpeed }): Promise<BridgeQuote> {
    throw new BridgeRefusal("Relay transfers are made by the lane funder, not planned by hand");
  }

  /**
   * The next source transaction to sign, or null when none is due (one is in flight, or the deposit is already signed). The quote
   * is verified again first: what comes back is built from the verified steps only.
   */
  async nextSourceTx(op: BridgeOpRow, w: BridgeWallets): Promise<PreparedTx | null> {
    const live = (label: string) => op.sourceTxs.find((t) => t.label === label && t.state !== "expired" && t.state !== "failed");
    if (live("deposit")) return null;
    const approve = live("approve");
    if (approve && approve.state !== "confirmed") return null;

    const { verdict, gas, readAt } = await this.verify(op, w);
    const step = approve ? verdict.steps.find((s) => s.id === "deposit") : verdict.steps[0];
    if (!step) throw new SourceRefusal("The verified quote has no deposit step");
    const signBy = Math.min(op.plan.lane!.quote.quotedAt + LANE_QUOTE_MAX_AGE_MS, readAt + gas.priceLeftMs);
    if (step.family === "evm") {
      const payload = { to: step.to, data: step.data, value: "0" };
      // The two transactions share what the limit leaves for the network fee: this one may take what the other doesn't need. The approval
      // leaves the deposit the room it will need to be signed, or its own fee would be spent for nothing.
      const room = BigInt(Math.floor((verdict.networkFeeRoomUsd / gas.coinUsd) * 10 ** CHAINS[op.sourceChain].nativeDecimals));
      const other = step.id === "deposit" ? BigInt(approve?.fee ?? 0) : gas.deposit * BigInt(signingRoom(op.sourceChain));
      const maxFee = room > other ? room - other : 0n;
      return { label: step.id, payload, maxFee, signBy, ...(approve && step.id === "deposit" ? { dependsOnPrevious: true } : {}) };
    }
    const build = this.chains.get(op.sourceChain).buildInstructions;
    if (!build) throw new SourceRefusal(`${CHAINS[op.sourceChain].name} can't build a program call`);
    const tx = await build.call(this.chains.get(op.sourceChain), w.source, step.id, step.instructions, { mint: op.sourceAsset, amount: BigInt(op.amount) });
    return { ...tx, signBy };
  }

  /** Verifies the stored quote against the operation alone. Throws SourceRefusal (nothing was signed) with the reason. */
  private async verify(op: BridgeOpRow, w: BridgeWallets): Promise<{ verdict: Extract<RelayVerdict, { ok: true }>; gas: OriginGas; readAt: number }> {
    const lane = op.plan.lane;
    if (op.kind !== "lane" || !op.strategyId || !lane || lane.provider !== "relay") throw new SourceRefusal("This operation is not a Relay lane transfer");
    // The recipient is the strategy's own wallet on the destination chain, and the sender its own wallet on the source chain: from the
    // strategy's lanes, not from anything the quote or the operation row names.
    const strategy = this.store.getStrategy(op.strategyId);
    const lanes = strategy ? this.store.lanesOf(strategy) : [];
    const ownLane = (chain: ChainKey, walletId: string) => lanes.some((l) => l.chain === chain && l.walletId === walletId);
    if (!ownLane(op.sourceChain, op.sourceWalletId) || !ownLane(op.destChain, op.destWalletId))
      throw new SourceRefusal("The wallets of this transfer are not both lanes of its strategy");
    if (normalizeAsset(op.destChain, op.recipient) !== normalizeAsset(op.destChain, this.store.getWallet(op.destWalletId)?.address ?? ""))
      throw new SourceRefusal("The operation's recipient is not its destination wallet");
    const src = relayStable(op.sourceChain as RelayChain, op.sourceAsset);
    const dst = relayStable(op.destChain as RelayChain, op.destAsset);
    if (!src || !dst) throw new SourceRefusal("Only USDT and USDC move between lanes");

    // The amount is exactly what the transfer's credits add up to.
    const credits = this.store.db.prepare("SELECT amount FROM credits WHERE batch_id = ?").all(laneBatchId(op.id)) as { amount: string }[];
    const sum = credits.reduce((total, c) => total + BigInt(c.amount), 0n);
    if (credits.length === 0 || sum !== BigInt(op.amount)) throw new SourceRefusal("The transfer's amount is not the sum of the credits it consumed");

    // Fees may have risen since the quote was taken, so they are read now. One that can't be read now is not a refusal: the step is tried again.
    const gas = await originGas({ chains: this.chains, prices: this.prices }, op.sourceChain, op.sourceAsset, { fresh: true });
    const readAt = this.clock();
    // After the last read that can take its time: a quote goes stale meanwhile.
    if (this.clock() - lane.quote.quotedAt > LANE_QUOTE_MAX_AGE_MS) throw new SourceRefusal("The quote is too old to sign");
    if (gas === null) throw new Error(`The network fee on ${CHAINS[op.sourceChain].name} can't be read, so the transfer's cost is unknown`);
    const verdict = await verifyRelayQuote(lane.quote.raw, {
      ...relayMoveOf({
        sourceChain: op.sourceChain,
        destChain: op.destChain,
        sourceAsset: op.sourceAsset,
        destAsset: op.destAsset,
        amount: BigInt(op.amount),
        sourceAddress: w.source,
        destAddress: w.dest,
      }),
      maxFeePct: this.store.getSettings().crossChain.maxBridgeFeePct,
      ownGasUsd: gas.usd,
      coinUsd: gas.coinUsd,
      now: Math.floor(this.clock() / 1000),
    });
    if (!verdict.ok) throw new SourceRefusal(`Relay's quote no longer passes (${verdict.code}): ${verdict.reason}`);
    if (verdict.requestId !== lane.quote.requestId) throw new SourceRefusal("The quote's request id is not the one the operation was made with");
    return { verdict, gas, readAt };
  }

  /** The deposit is mined: the request id is its identity from here (kept unique in message_hash, one operation per request). */
  async readBurn(op: BridgeOpRow): Promise<BurnOutcome> {
    const record = op.sourceTxs.find((t) => t.label === "deposit" && t.state === "confirmed");
    const requestId = op.plan.lane?.quote.requestId;
    if (!record || !requestId || op.sourceTxHash !== record.signed.hash)
      return { state: "mismatch", error: "The confirmed deposit is not the transaction this operation stored" };
    return { state: "confirmed", message: requestId, messageHash: requestId };
  }

  async arrival(op: BridgeOpRow): Promise<ArrivalOutcome> {
    const lane = op.plan.lane;
    if (!lane) return { state: "mismatch", error: "This operation has no Relay quote" };
    const status = await this.client.status(lane.quote.requestId);
    if (status.status === "failure")
      return {
        state: "mismatch",
        error: `Relay reports that the transfer failed${status.failReason ? ` (${status.failReason})` : ""} and has not refunded it`,
      };
    if (status.status !== "success" && status.status !== "refund") return { state: "pending" };
    const hashes = status.txHashes ?? [];
    // Not believed until the monitor shows the money on the wallet that should have it. A refund goes back to the source wallet; the
    // order also names a refund on the destination chain (to the destination wallet, in its coin), which is money of the strategy that
    // is already where the transfer was going: it is credited as an arrival, without the fill's floor.
    const onSource = status.status === "refund" ? this.paidBy(op.id, op.sourceWalletId, op.sourceAsset, hashes) : null;
    const onDest = onSource ? null : this.paidBy(op.id, op.destWalletId, op.destAsset, hashes);
    const hit = onSource ?? onDest;
    if (!hit) return { state: "pending" };
    const refund = onSource !== null;
    if (status.status === "success" && hit.amount < BigInt(lane.quote.minOut))
      return { state: "mismatch", error: `The destination wallet received ${hit.amount}, below the order's floor of ${lane.quote.minOut}` };
    // Never more than the transfer can pay: a status naming someone's larger deposit is not this transfer's money.
    const ceiling = payoutCeiling(op, refund ? "refund" : "fill");
    if (hit.amount > ceiling)
      return { state: "mismatch", error: `The ${refund ? "refund" : "fill"} Relay names paid ${hit.amount}, more than this transfer can pay (${ceiling})` };
    return { state: refund ? "refunded" : "arrived", amount: hit.amount, txHash: hit.txHash };
  }

  /**
   * The largest transfer of `asset` to `walletId` in one of these transactions, among the deposits held while this transfer was
   * under way (lane-holds.ts) and not taken by another transfer. Relay's status is untrusted: a transaction it names counts only if
   * it paid this wallet after this transfer's money left, so an older deposit can never be passed off as the fill or the refund.
   */
  private paidBy(opId: string, walletId: string, asset: string, hashes: string[]): { amount: bigint; txHash: string } | null {
    let best: { amount: bigint; txHash: string } | null = null;
    const wanted = new Set(hashes.map((h) => h.toLowerCase()));
    const rows = this.store.db
      .prepare(
        `SELECT d.tx_hash, d.amount FROM deposits d
         WHERE d.wallet_id = ? AND d.asset = ? AND d.simulated = 0 AND d.status = 'pending' AND d.note = ?
           AND NOT EXISTS (SELECT 1 FROM bridge_ops b WHERE b.kind = 'lane' AND b.id != ? AND LOWER(b.dest_tx_hash) = LOWER(d.tx_hash))`,
      )
      .all(walletId, asset, HELD_NOTE, opId) as { tx_hash: string; amount: string }[];
    for (const row of rows) {
      if (!wanted.has(row.tx_hash.toLowerCase())) continue;
      const amount = BigInt(row.amount);
      if (!best || amount > best.amount) best = { amount, txHash: row.tx_hash };
    }
    return best;
  }

  async attestation(): Promise<AttestationOutcome> {
    throw new BridgeRefusal("A Relay transfer has no attestation");
  }
  async isReceived(): Promise<boolean> {
    throw new BridgeRefusal("A Relay transfer is not received by a transaction of ours");
  }
  receiveTx(): PreparedTx {
    throw new BridgeRefusal("A Relay transfer is not received by a transaction of ours");
  }
  mintedFrom(): bigint {
    throw new BridgeRefusal("A Relay transfer mints nothing");
  }
}
